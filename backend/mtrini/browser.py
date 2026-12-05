"""The agent's own browser.

Drives a browser already on the machine (Edge or Chrome) through the Chrome DevTools Protocol, with a
profile of its own under `.mtrini/browser/` so it never touches the user's tabs, cookies or passwords.
It runs hidden by default; `show()` reopens it as a normal window so the user can sign in to a site
themselves, and the sign-in stays in that profile.

Rules built in here, not left to the model:
- it never types into a password field;
- a click that looks like it sends, posts, buys, deletes or confirms is refused unless the caller says
  the user approved it (the `browser_act` tool, which asks first).
"""
from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any

import httpx

from .proc import NO_WINDOW

TEXT_LIMIT = 12000
MAX_ELEMENTS = 80
RISKY = re.compile(
    r"\b(send|submit|post|publish|tweet|reply|share|buy|purchase|order|pay|checkout|check out|place order|"
    r"subscribe|sign up|register|delete|remove|confirm|accept|agree|apply|transfer|donate|book|reserve|"
    r"unsubscribe|cancel subscription|save changes|update|upload|invite|follow|like|vote|"
    r"envoyer|publier|acheter|payer|commander|supprimer|confirmer|valider|accepter|s'inscrire)\b", re.I)
SEARCHY = re.compile(r"search|query|recherche|find|keyword", re.I)

_WINDOWS = [
    r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe",
    r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe",
    r"%ProgramFiles%\Google\Chrome\Application\chrome.exe",
    r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe",
    r"%LocalAppData%\Google\Chrome\Application\chrome.exe",
    r"%ProgramFiles%\BraveSoftware\Brave-Browser\Application\brave.exe",
]
_MAC = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
]
_LINUX = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"]


class BrowserError(Exception):
    pass


def find_browser() -> str | None:
    """Path of a Chromium-family browser on this machine, or None."""
    override = os.environ.get("MTRINI_BROWSER")
    if override:
        return override if Path(override).exists() else shutil.which(override)
    if os.name == "nt":
        for p in _WINDOWS:
            full = os.path.expandvars(p)
            if Path(full).exists():
                return full
        return None
    for p in _MAC:
        if Path(p).exists():
            return p
    for name in _LINUX:
        found = shutil.which(name)
        if found:
            return found
    return None


def profile_dir(root: Path) -> Path:
    from .agent.session import keep_private

    d = root / ".mtrini" / "browser"
    if not d.exists():
        d.mkdir(parents=True, exist_ok=True)
        keep_private(root)
    return d


def looks_risky(el: dict[str, Any]) -> bool:
    """True when clicking this element probably does something for real: send, buy, delete, confirm."""
    label = " ".join(str(el.get(k) or "") for k in ("text", "aria", "value", "title")).strip()
    if el.get("type") == "submit" and not SEARCHY.search(" ".join(str(el.get(k) or "") for k in ("form", "name", "aria", "text"))):
        return True
    return bool(RISKY.search(label))


def is_search_field(el: dict[str, Any]) -> bool:
    if el.get("type") == "search" or el.get("role") == "searchbox":
        return True
    if str(el.get("name") or "").lower() in ("q", "s", "query", "search") or str(el.get("id") or "").lower() in ("q", "search"):
        return True
    return bool(SEARCHY.search(" ".join(str(el.get(k) or "") for k in ("name", "id", "aria", "placeholder", "form"))))


# Runs in the page: reads the visible text and numbers the things that can be clicked or typed into.
_READ_JS = r"""
(() => {
  const seen = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0';
  };
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 90);
  const nodes = [...document.querySelectorAll('a[href], button, input, textarea, select, [role=button], [role=link], [role=tab], [role=menuitem], [role=searchbox], [contenteditable=true]')];
  const els = [];
  window.__mtrini = [];
  for (const el of nodes) {
    if (els.length >= __MAX__) break;
    if (!seen(el) || el.disabled) continue;
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (tag === 'input' && type === 'hidden') continue;
    const form = el.closest('form');
    const d = {
      i: els.length, tag, type,
      role: el.getAttribute('role') || '',
      text: clean(el.innerText || el.value || ''),
      aria: clean(el.getAttribute('aria-label')), title: clean(el.getAttribute('title')),
      name: el.getAttribute('name') || '', id: el.id || '',
      placeholder: clean(el.getAttribute('placeholder')),
      value: tag === 'input' && type !== 'password' ? clean(el.value) : '',
      href: tag === 'a' ? el.href : '',
      form: form ? clean((form.getAttribute('role') || '') + ' ' + (form.getAttribute('action') || '') + ' ' + (form.id || '') + ' ' + (form.getAttribute('name') || '')) : '',
    };
    window.__mtrini.push(el);
    els.push(d);
  }
  const main = document.querySelector('main, article, [role=main]') || document.body;
  return { url: location.href, title: document.title, text: (main ? main.innerText : '').replace(/\n{3,}/g, '\n\n').slice(0, __LIMIT__), elements: els };
})()
""".replace("__MAX__", str(MAX_ELEMENTS)).replace("__LIMIT__", str(TEXT_LIMIT))

_DESCRIBE_JS = r"""
((i) => {
  const el = (window.__mtrini || [])[i];
  if (!el || !el.isConnected) return null;
  const tag = el.tagName.toLowerCase();
  const form = el.closest('form');
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 90);
  return { tag, type: (el.getAttribute('type') || '').toLowerCase(), role: el.getAttribute('role') || '',
    text: clean(el.innerText || el.value || ''), aria: clean(el.getAttribute('aria-label')), title: clean(el.getAttribute('title')),
    name: el.getAttribute('name') || '', id: el.id || '', placeholder: clean(el.getAttribute('placeholder')),
    value: tag === 'input' ? '' : clean(el.value),
    form: form ? clean((form.getAttribute('role') || '') + ' ' + (form.getAttribute('action') || '') + ' ' + (form.id || '') + ' ' + (form.getAttribute('name') || '')) : '' };
})
"""

_CLICK_JS = r"""
((i) => {
  const el = window.__mtrini[i]; el.scrollIntoView({block: 'center'});
  const r = el.getBoundingClientRect(), W = innerWidth || 1, H = innerHeight || 1;
  el.click();
  return {x: r.left / W, y: r.top / H, w: r.width / W, h: r.height / H};
})
"""

_TYPE_JS = r"""
((i, text, enter) => {
  const el = window.__mtrini[i];
  el.scrollIntoView({block: 'center'});
  const r = el.getBoundingClientRect(), W = innerWidth || 1, H = innerHeight || 1;
  const box = {x: r.left / W, y: r.top / H, w: r.width / W, h: r.height / H};
  el.focus();
  if (el.isContentEditable) { el.textContent = text; }
  else {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, text);
  }
  el.dispatchEvent(new Event('input', {bubbles: true}));
  el.dispatchEvent(new Event('change', {bubbles: true}));
  if (enter) {
    for (const type of ['keydown', 'keypress', 'keyup'])
      el.dispatchEvent(new KeyboardEvent(type, {key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true}));
    const form = el.closest('form');
    if (form) { if (form.requestSubmit) form.requestSubmit(); else form.submit(); }
  }
  return box;
})
"""


class Browser:
    """One browser process and one tab for a workspace."""

    def __init__(self, root: Path):
        self.root = root
        self.proc: subprocess.Popen | None = None
        self.port = 0
        self.headless = True
        self.ws: Any = None
        self._id = 0
        self._lock = asyncio.Lock()
        self._pending: dict[int, asyncio.Future] = {}
        self._reader_task: asyncio.Task | None = None
        self.last: dict[str, Any] = {}  # the bot's last move, for the live view: what it did and where

    # ---- process ----
    def running(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    async def start(self, headless: bool = True, url: str = "about:blank") -> None:
        exe = find_browser()
        if not exe:
            raise BrowserError("No Edge or Chrome was found on this computer. Install one, or set MTRINI_BROWSER "
                               "to a Chromium-based browser.")
        prof = profile_dir(self.root)
        port_file = prof / "DevToolsActivePort"
        try:
            port_file.unlink()
        except OSError:
            pass
        args = [exe, "--remote-debugging-port=0", f"--user-data-dir={prof}", "--no-first-run",
                "--no-default-browser-check", "--disable-features=Translate", "--window-size=1200,860"]
        if headless:
            args += ["--headless=new", "--disable-gpu"]
        args.append(url)
        kw = NO_WINDOW if headless else {}
        self.proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kw)
        self.headless = headless
        for _ in range(100):  # the browser writes its port once it is listening
            if port_file.exists():
                try:
                    self.port = int(port_file.read_text(encoding="utf-8").splitlines()[0])
                    break
                except (ValueError, IndexError, OSError):
                    pass
            if not self.running():
                raise BrowserError("The browser closed while starting. Is another copy using this profile?")
            await asyncio.sleep(0.1)
        else:
            raise BrowserError("The browser did not start in time.")
        await self._attach()

    async def _attach(self) -> None:
        import websockets

        async with httpx.AsyncClient(timeout=5) as c:
            for _ in range(40):
                try:
                    tabs = (await c.get(f"http://127.0.0.1:{self.port}/json/list")).json()
                except (httpx.HTTPError, ValueError):
                    tabs = []
                pages = [t for t in tabs if t.get("type") == "page" and t.get("webSocketDebuggerUrl")]
                if pages:
                    break
                await asyncio.sleep(0.15)
            else:
                raise BrowserError("The browser has no tab to use.")
        self.ws = await websockets.connect(pages[0]["webSocketDebuggerUrl"], max_size=40_000_000, origin=None)
        self._pending = {}
        self._reader_task = asyncio.create_task(self._reader(self.ws, self._pending))
        await self.cdp("Page.enable")

    @staticmethod
    async def _reader(ws: Any, pending: dict[int, asyncio.Future]) -> None:
        """Hands each answer to the call waiting for it, so the bot and the live view can both talk to the tab."""
        try:
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                fut = pending.pop(msg.get("id"), None) if isinstance(msg, dict) and "id" in msg else None
                if fut is not None and not fut.done():
                    fut.set_result(msg)
        except Exception:  # noqa: BLE001 - the connection closed
            pass
        finally:
            for fut in pending.values():
                if not fut.done():
                    fut.set_exception(BrowserError("The browser closed."))
            pending.clear()

    async def stop(self) -> None:
        if self._reader_task is not None:
            self._reader_task.cancel()
            self._reader_task = None
        if self.ws is not None:
            try:
                await self.ws.close()
            except Exception:
                pass
            self.ws = None
        if self.running():
            assert self.proc is not None
            self.proc.terminate()
            try:
                await asyncio.to_thread(self.proc.wait, 5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        self.proc = None

    async def ensure(self) -> None:
        if not self.running() or self.ws is None:
            await self.stop()
            await self.start(headless=True)

    # ---- protocol ----
    async def cdp(self, method: str, params: dict | None = None, timeout: float = 30) -> dict:
        if self.ws is None:
            raise BrowserError("The browser is not running.")
        self._id += 1
        mid = self._id
        pending = self._pending
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        pending[mid] = fut
        try:
            try:
                await self.ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
            except Exception:  # noqa: BLE001 - the connection is gone
                raise BrowserError("The browser closed.") from None
            try:
                msg = await asyncio.wait_for(fut, timeout)
            except asyncio.TimeoutError:
                raise BrowserError(f"The browser did not answer {method} in time.") from None
        finally:
            pending.pop(mid, None)
        if "error" in msg:
            raise BrowserError(str(msg["error"].get("message", "browser error")))
        return msg.get("result", {})

    async def js(self, expression: str, timeout: float = 30) -> Any:
        res = await self.cdp("Runtime.evaluate", {"expression": expression, "returnByValue": True,
                                                  "awaitPromise": True}, timeout)
        if res.get("exceptionDetails"):
            raise BrowserError("The page raised an error: " + str(res["exceptionDetails"].get("text", ""))[:200])
        return res.get("result", {}).get("value")

    async def _settle(self, timeout: float = 20) -> None:
        end = time.time() + timeout
        await asyncio.sleep(0.25)
        while time.time() < end:
            try:
                if await self.js("document.readyState", 5) == "complete":
                    break
            except BrowserError:
                pass  # navigating: the old page is gone, the new one is not ready
            await asyncio.sleep(0.25)
        await asyncio.sleep(0.4)  # let late scripts paint

    # ---- actions ----
    async def open(self, url: str) -> dict:
        if not re.match(r"^https?://", url, re.I):
            if re.match(r"^[a-z][a-z0-9+.-]*:", url, re.I):
                raise BrowserError("Only http and https pages can be opened.")
            url = "https://" + url
        async with self._lock:
            await self.ensure()
            self.last = {"what": "open", "label": url, "at": time.time()}
            await self.cdp("Page.navigate", {"url": url})
            await self._settle()
            return await self._read()

    async def _read(self) -> dict:
        page = await self.js(_READ_JS)
        if not isinstance(page, dict):
            raise BrowserError("The page could not be read.")
        return page

    async def read(self) -> dict:
        async with self._lock:
            await self.ensure()
            return await self._read()

    async def _describe(self, index: int) -> dict:
        el = await self.js(f"{_DESCRIBE_JS}({int(index)})")
        if not el:
            raise BrowserError(f"There is no element [{index}] on this page any more. Read the page again.")
        return el

    async def click(self, index: int, approved: bool = False) -> dict:
        async with self._lock:
            await self.ensure()
            el = await self._describe(index)
            if not approved and looks_risky(el):
                raise BrowserError(f"[{index}] \"{el.get('text') or el.get('aria')}\" looks like it sends, buys, deletes or "
                                   "confirms something. Use browser_act for that: it asks the user first.")
            box = await self.js(f"{_CLICK_JS}({int(index)})")
            self.last = {"what": "click", "label": el.get("text") or el.get("aria") or el.get("title") or "",
                         "box": box if isinstance(box, dict) else None, "at": time.time()}
            await self._settle(12)
            return await self._read()

    async def type(self, index: int, text: str, enter: bool = False, approved: bool = False) -> dict:
        async with self._lock:
            await self.ensure()
            el = await self._describe(index)
            if el.get("type") == "password":
                raise BrowserError("Passwords are never typed by the agent. Ask the user to open this browser "
                                   "(Show browser) and sign in themselves; the sign-in is kept.")
            if el.get("tag") not in ("input", "textarea", "select") and el.get("role") not in ("searchbox", "textbox"):
                if not await self.js(f"!!window.__mtrini[{int(index)}].isContentEditable"):
                    raise BrowserError(f"[{index}] is not something you can type into.")
            if enter and not approved and not is_search_field(el):
                raise BrowserError("Pressing Enter here may send a message or a form. Type without enter, then use "
                                   "browser_act on the button: it asks the user first.")
            box = await self.js(f"{_TYPE_JS}({int(index)}, {json.dumps(text)}, {'true' if enter else 'false'})")
            self.last = {"what": "type", "label": el.get("placeholder") or el.get("aria") or el.get("name") or "",
                         "box": box if isinstance(box, dict) else None, "at": time.time()}
            if enter:
                await self._settle(12)
            return await self._read()

    async def screenshot(self) -> Path:
        async with self._lock:
            await self.ensure()
            res = await self.cdp("Page.captureScreenshot", {"format": "png"})
            d = self.root / ".mtrini" / "browser-shots"
            d.mkdir(parents=True, exist_ok=True)
            p = d / f"shot-{time.strftime('%Y%m%d-%H%M%S')}.png"
            p.write_bytes(base64.b64decode(res.get("data", "")))
            return p

    async def current_url(self) -> str:
        try:
            return str(await self.js("location.href", 5) or "")
        except BrowserError:
            return ""

    async def show(self) -> str:
        """Reopen as a normal window, on the same page, so the user can sign in or look."""
        async with self._lock:
            url = await self.current_url() if self.running() and self.ws is not None else ""
            await self.stop()
            await self.start(headless=False, url=url if url.startswith("http") else "about:blank")
            return url

    async def hide(self) -> None:
        async with self._lock:
            url = await self.current_url() if self.running() and self.ws is not None else ""
            await self.stop()
            await self.start(headless=True, url=url if url.startswith("http") else "about:blank")

    # ---- the live view: the app shows this tab and the user can use it ----
    async def page_info(self) -> dict[str, Any]:
        """Where the tab is, from its history (works while a page is still loading)."""
        h = await self.cdp("Page.getNavigationHistory", timeout=5)
        entries, i = h.get("entries") or [], int(h.get("currentIndex") or 0)
        cur = entries[i] if 0 <= i < len(entries) else {}
        return {"url": cur.get("url", ""), "title": cur.get("title", ""), "back": i > 0,
                "forward": i < len(entries) - 1}

    async def frame(self, quality: int = 60) -> dict[str, Any]:
        """A JPEG of what the tab shows now, with where it is and the bot's last move."""
        if not self.running() or self.ws is None:
            raise BrowserError("The browser is not open.")
        shot = await self.cdp("Page.captureScreenshot", {"format": "jpeg", "quality": quality}, timeout=10)
        info = await self.page_info()
        last = self.last if self.last and time.time() - float(self.last.get("at") or 0) < 6 else {}
        return {**info, "image": "data:image/jpeg;base64," + str(shot.get("data", "")), "last": last}

    async def _size(self) -> tuple[float, float]:
        m = await self.cdp("Page.getLayoutMetrics", timeout=5)
        v = m.get("cssVisualViewport") or m.get("visualViewport") or {}
        return float(v.get("clientWidth") or 1200), float(v.get("clientHeight") or 860)

    async def user_input(self, ev: dict[str, Any]) -> None:
        """What the user did in the live view: a click, typing, a key, scrolling, an address.

        This is the user's own hand, so the bot's rules (no passwords, ask before sending) do not apply here.
        Points come as fractions of the picture, so any size of view maps onto the page."""
        kind = str(ev.get("type") or "")
        if kind == "navigate":
            url = to_address(str(ev.get("url") or ""))
            if not self.running() or self.ws is None:
                async with self._lock:
                    await self.ensure()
            await self.cdp("Page.navigate", {"url": url}, timeout=15)
            return
        if not self.running() or self.ws is None:
            raise BrowserError("The browser is not open.")
        if kind in ("back", "forward"):
            h = await self.cdp("Page.getNavigationHistory", timeout=5)
            i = int(h.get("currentIndex") or 0) + (-1 if kind == "back" else 1)
            entries = h.get("entries") or []
            if 0 <= i < len(entries):
                await self.cdp("Page.navigateToHistoryEntry", {"entryId": entries[i]["id"]}, timeout=10)
            return
        if kind == "reload":
            await self.cdp("Page.reload", timeout=10)
            return
        if kind == "text":
            text = str(ev.get("text") or "")[:2000]
            if text:
                await self.cdp("Input.insertText", {"text": text}, timeout=5)
            return
        if kind == "key":
            key = str(ev.get("key") or "")
            if key not in KEYS:
                raise BrowserError("That key is not passed on.")
            code, vk, text = KEYS[key]
            mods = _modifiers(ev)
            down: dict[str, Any] = {"type": "keyDown" if text else "rawKeyDown", "key": key, "code": code,
                                    "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk, "modifiers": mods}
            if text:
                down["text"] = text
            await self.cdp("Input.dispatchKeyEvent", down, timeout=5)
            await self.cdp("Input.dispatchKeyEvent", {"type": "keyUp", "key": key, "code": code,
                                                      "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk,
                                                      "modifiers": mods}, timeout=5)
            return
        w, h = await self._size()
        x = max(0.0, min(1.0, float(ev.get("x") or 0))) * w
        y = max(0.0, min(1.0, float(ev.get("y") or 0))) * h
        if kind == "scroll":
            await self.cdp("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": x, "y": y, "deltaX": 0,
                                                        "deltaY": max(-3000.0, min(3000.0, float(ev.get("dy") or 0)))},
                           timeout=5)
            return
        if kind == "click":
            await self.cdp("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y}, timeout=5)
            for t in ("mousePressed", "mouseReleased"):
                await self.cdp("Input.dispatchMouseEvent", {"type": t, "x": x, "y": y, "button": "left",
                                                            "clickCount": 1}, timeout=5)
            return
        raise BrowserError("Unknown action.")


# Keys the live view passes on: name -> (code, Windows key code, text it types)
KEYS: dict[str, tuple[str, int, str]] = {
    "Enter": ("Enter", 13, "\r"), "Backspace": ("Backspace", 8, ""), "Tab": ("Tab", 9, ""),
    "Escape": ("Escape", 27, ""), "Delete": ("Delete", 46, ""), "ArrowLeft": ("ArrowLeft", 37, ""),
    "ArrowUp": ("ArrowUp", 38, ""), "ArrowRight": ("ArrowRight", 39, ""), "ArrowDown": ("ArrowDown", 40, ""),
    "Home": ("Home", 36, ""), "End": ("End", 35, ""), "PageUp": ("PageUp", 33, ""), "PageDown": ("PageDown", 34, ""),
}


def _modifiers(ev: dict[str, Any]) -> int:
    return (1 if ev.get("alt") else 0) | (2 if ev.get("ctrl") else 0) | (4 if ev.get("meta") else 0) | (8 if ev.get("shift") else 0)


def to_address(text: str) -> str:
    """What the user typed in the address bar, as a page: a web address, or else a search."""
    from urllib.parse import quote_plus

    t = text.strip()
    if not t:
        raise BrowserError("Type an address or a search.")
    if re.match(r"^https?://", t, re.I):
        return t
    if re.match(r"^[a-z][a-z0-9+.-]*:", t, re.I) and not re.match(r"^[\w.-]+:\d+", t):
        raise BrowserError("Only http and https pages can be opened.")
    if " " not in t and re.match(r"^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?(/.*)?$", t):
        return ("http://" if t.startswith("localhost") else "https://") + t
    return "https://duckduckgo.com/?q=" + quote_plus(t)


_OPEN: dict[str, Browser] = {}


def for_root(root: Path) -> Browser:
    key = str(root.resolve())
    if key not in _OPEN:
        _OPEN[key] = Browser(root)
    return _OPEN[key]


def status(root: Path) -> dict[str, Any]:
    b = _OPEN.get(str(root.resolve()))
    return {"available": find_browser() is not None, "running": bool(b and b.running()),
            "visible": bool(b and b.running() and not b.headless)}


async def close_all() -> None:
    for b in list(_OPEN.values()):
        try:
            await b.stop()
        except Exception:
            pass
    _OPEN.clear()


def render(page: dict[str, Any]) -> str:
    """The page as text for the model: where it is, what it says, what can be clicked."""
    lines = [f"URL: {page.get('url', '')}", f"Title: {page.get('title', '')}", ""]
    els = page.get("elements") or []
    if els:
        lines.append("Things you can use (give the number to browser_click or browser_type):")
        for e in els:
            label = e.get("text") or e.get("aria") or e.get("placeholder") or e.get("title") or e.get("name") or ""
            kind = e.get("tag", "")
            if kind == "input":
                kind = f"input:{e.get('type') or 'text'}"
            extra = f" = \"{e['value']}\"" if e.get("value") else ""
            lines.append(f"[{e['i']}] {kind} \"{label}\"{extra}")
        lines.append("")
    lines.append("Text on the page:")
    lines.append(str(page.get("text") or "(no readable text)"))
    return "\n".join(lines)
