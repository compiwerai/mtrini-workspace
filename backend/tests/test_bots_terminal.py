"""Mtrini Bots: the Terminal tab, each bot's command setting, the live browser view, and the local-only guard."""
from __future__ import annotations

import os
import sys

import anyio
import pytest
from fastapi.testclient import TestClient

from mtrini import bots, browser
from mtrini.agent import permissions
from mtrini.bots import runner, terminal
from mtrini.bots.app import app, local_origin

from .test_bots_together import Model, _idle, _use


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.setitem(sys.modules, "keyring", None)
    for d in (runner._STATE, runner._TASKS, runner._LOCKS, runner._GATES):
        d.clear()
    terminal.register()
    yield


# ---- the command setting ----
@pytest.mark.parametrize("cmd", [
    "dir", "ls -la", "python report.py", "echo hi > notes.txt", "type notes\\a.txt", "dir /b", "git status",
    "npm run build", "npm install lodash",
])
def test_in_its_folder_allows_commands_that_stay_inside(tmp_path, cmd):
    assert terminal.stays_in_folder(tmp_path, cmd)


@pytest.mark.parametrize("cmd", [
    "rm notes.txt", "del notes.txt", "Remove-Item x", "rd /s /q out", "rm -rf build", "cat ../secret.txt",
    "type ..\\..\\x", "dir C:\\Users", "cd D:", "type %USERPROFILE%\\x", "Get-Content $env:APPDATA\\x",
    "ls ~/Documents", "copy a \\\\server\\share", "cat /etc/passwd", "pip install requests", "npm i -g x",
    "git push", "winget install x", "taskkill /im x.exe", "shutdown /s", "echo hi && del x",
    "reg add HKCU\\x", "sudo ls", "",
])
def test_in_its_folder_asks_for_deleting_or_reaching_outside(tmp_path, cmd):
    assert not terminal.stays_in_folder(tmp_path, cmd)


def test_a_working_folder_outside_counts_as_outside(tmp_path):
    (tmp_path / "sub").mkdir()
    assert terminal.stays_in_folder(tmp_path, "dir", "sub")
    assert not terminal.stays_in_folder(tmp_path, "dir", str(tmp_path.parent))


def test_the_setting_decides_what_runs_without_asking():
    b = bots.create("Scout")
    root = bots.files_dir(b.id)
    assert not permissions.is_allowed(root, "execute_command", {"command": "dir"})  # ask: today's behaviour
    bots.update(b.id, {"commands": "folder"})
    assert permissions.is_allowed(root, "execute_command", {"command": "dir"})
    assert not permissions.is_allowed(root, "execute_command", {"command": "del x"})
    assert not permissions.is_allowed(root, "write_file", {})  # only commands
    bots.update(b.id, {"commands": "all"})
    assert permissions.is_allowed(root, "execute_command", {"command": "rm -rf build"})
    other = bots.create("Quill")
    assert not permissions.is_allowed(bots.files_dir(other.id), "execute_command", {"command": "dir"})
    with pytest.raises(bots.BotError):
        bots.update(b.id, {"commands": "yolo"})


def test_the_bots_commands_show_in_its_terminal(monkeypatch):
    _use(monkeypatch, Model(plans={"Scout": [("execute_command", {"command": "echo hello-from-scout"})]},
                            finals={"Scout": "Ran it."}))
    b = bots.create("Scout", provider="local", model="m")
    bots.update(b.id, {"commands": "folder"})
    seen = []

    async def go():
        runner.LISTENERS.append(lambda ev: _note(seen, ev))
        runner.start_turn(b.id, "say hello", "chat")
        await _idle(b.id)

    anyio.run(go)
    runner.LISTENERS.clear()
    [e] = terminal.history(b.id)
    assert e["who"] == "bot" and e["command"] == "echo hello-from-scout" and e["exit"] == 0
    assert "hello-from-scout" in e["output"]
    assert not (bots.files_dir(b.id) / "terminal.jsonl").exists()  # the log is out of the bot's reach
    kinds = [ev.get("entry", {}).get("running") for ev in seen if ev.get("type") == "terminal"]
    assert kinds == [True, None]  # shown while it runs, then with its output
    assert bots.conversation(b.id)[-1]["content"] == "Ran it."


async def _note(seen, ev):
    seen.append(ev)


def test_ask_still_asks(monkeypatch):
    _use(monkeypatch, Model(plans={"Scout": [("execute_command", {"command": "echo hi"})]}))
    b = bots.create("Scout", provider="local", model="m")

    async def go():
        runner.start_turn(b.id, "say hi", "chat")
        for _ in range(500):
            if not runner.busy(b.id):
                return
            await anyio.sleep(0.02)

    anyio.run(go)
    assert terminal.history(b.id) == []
    assert any(it.get("kind") == "approval" and it.get("state") == "pending" for it in bots.inbox(b.id))


def test_you_run_commands_in_the_bots_folder_over_the_api():
    b = bots.create("Scout")
    (bots.files_dir(b.id) / "a.txt").write_text("x")
    c = TestClient(app)
    assert c.post(f"/api/bots/{b.id}/terminal", json={"command": "  "}).status_code == 400
    events = []
    entry = anyio.run(terminal.run, b.id, "dir" if os.name == "nt" else "ls", events.append)
    assert entry["who"] == "you" and entry["exit"] == 0 and "a.txt" in entry["output"]
    assert any(ev.get("chunk") for ev in events) and events[-1]["entry"]["id"] == entry["id"]
    got = c.get(f"/api/bots/{b.id}/terminal").json()
    assert got["entries"][-1]["id"] == entry["id"] and got["running"] == ""
    assert c.delete(f"/api/bots/{b.id}/terminal").json() == {"entries": []}
    assert c.patch(f"/api/bots/{b.id}", json={"commands": "folder"}).json()["commands"] == "folder"


# ---- the live browser view ----
def test_the_address_bar_opens_addresses_and_searches_the_rest():
    assert browser.to_address("example.com") == "https://example.com"
    assert browser.to_address("https://a.b/c?d") == "https://a.b/c?d"
    assert browser.to_address("localhost:3000/x") == "http://localhost:3000/x"
    assert browser.to_address("cheap flights lisbon") == "https://duckduckgo.com/?q=cheap+flights+lisbon"
    with pytest.raises(browser.BrowserError):
        browser.to_address("file:///C:/secret.txt")
    with pytest.raises(browser.BrowserError):
        browser.to_address("javascript:alert(1)")


class FakeTab:
    """A browser tab that answers CDP calls, to check what the live view sends."""

    def __init__(self):
        self.sent = []

    async def __call__(self, method, params=None, timeout=30):
        self.sent.append((method, params or {}))
        if method == "Page.getLayoutMetrics":
            return {"cssVisualViewport": {"clientWidth": 1000, "clientHeight": 800}}
        if method == "Page.getNavigationHistory":
            return {"currentIndex": 1, "entries": [{"id": 7, "url": "https://a.test/", "title": "A"},
                                                   {"id": 8, "url": "https://b.test/", "title": "B"}]}
        if method == "Page.captureScreenshot":
            return {"data": "AAAA"}
        return {}


def _fake_browser(monkeypatch, tmp_path):
    b = browser.Browser(tmp_path)
    tab = FakeTab()
    monkeypatch.setattr(b, "cdp", tab)
    monkeypatch.setattr(b, "running", lambda: True)
    b.ws = object()
    return b, tab


def test_the_live_view_maps_clicks_keys_and_history(monkeypatch, tmp_path):
    b, tab = _fake_browser(monkeypatch, tmp_path)
    anyio.run(b.user_input, {"type": "click", "x": 0.5, "y": 0.25})
    presses = [p for m, p in tab.sent if m == "Input.dispatchMouseEvent"]
    assert [p["type"] for p in presses] == ["mouseMoved", "mousePressed", "mouseReleased"]
    assert (presses[1]["x"], presses[1]["y"]) == (500, 200)
    tab.sent.clear()
    anyio.run(b.user_input, {"type": "key", "key": "Enter"})
    assert [p["type"] for _, p in tab.sent] == ["keyDown", "keyUp"] and tab.sent[0][1]["text"] == "\r"
    with pytest.raises(browser.BrowserError):
        anyio.run(b.user_input, {"type": "key", "key": "F12"})
    tab.sent.clear()
    anyio.run(b.user_input, {"type": "back"})
    assert ("Page.navigateToHistoryEntry", {"entryId": 7}) in tab.sent
    frame = anyio.run(b.frame)
    assert frame["url"] == "https://b.test/" and frame["back"] and not frame["forward"]
    assert frame["image"].startswith("data:image/jpeg;base64,")


def test_the_frame_endpoint_says_when_the_browser_is_closed():
    b = bots.create("Scout")
    c = TestClient(app)
    assert c.get(f"/api/bots/{b.id}/browser/frame").json() == {"open": False}
    assert c.post(f"/api/bots/{b.id}/browser/input", json={"type": "click"}).status_code == 400


# ---- only the app's own screens may make it act ----
def test_other_websites_cannot_make_the_app_act():
    assert local_origin(None) and local_origin("http://127.0.0.1:8789") and local_origin("http://localhost:5173")
    assert not local_origin("https://evil.example") and not local_origin("null")
    b = bots.create("Scout")
    c = TestClient(app)
    r = c.post(f"/api/bots/{b.id}/terminal", json={"command": "dir"}, headers={"Origin": "https://evil.example"})
    assert r.status_code == 403 and terminal.history(b.id) == []
    r = c.get(f"/api/bots/{b.id}", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in r.headers  # and it cannot read the answers either
    r = c.get(f"/api/bots/{b.id}", headers={"Origin": "http://127.0.0.1:8789"})
    assert r.headers.get("access-control-allow-origin") == "http://127.0.0.1:8789"
