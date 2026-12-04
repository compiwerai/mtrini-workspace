"""Connectors: MCP servers your bots can use, added once and switched on for all bots or chosen ones.

They are real MCP servers, run by the same client as Mtrini Workspace: a program on this computer (stdio) or a
URL (streamable HTTP). Keys and tokens go to the system keychain, never into a file a bot can read; they are put
in the server's environment only when it starts. A bot asks before it uses a connector's tool, like any action.
"""
from __future__ import annotations

import json
import secrets
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

from .. import mcp
from ..config import delete_secret, get_secret, set_secret, user_dir
from . import BotError, files_dir, home, list_bots, oauth

SERVICE = "mtrini-bots-connector"

# Ready-made connectors. Services you sign in to on their own page (OAuth), never by pasting a token, and
# servers that run on this computer and need no account. `needs` is the program that runs it.
SIGN_IN = "Sign in on the service's own page. Mtrini Bots never sees your password."
CATALOG: list[dict[str, Any]] = [
    {"key": "github", "name": "github", "title": "GitHub", "blurb": "Issues, pull requests, code and repos.", "auth": "gh", "needs": "gh",
     "transport": "http", "url": "https://api.githubcopilot.com/mcp/", "docs": "https://github.com/github/github-mcp-server"},
    {"key": "notion", "name": "notion", "title": "Notion", "blurb": "Search, read and update your pages.", "auth": "oauth",
     "transport": "http", "url": "https://mcp.notion.com/mcp", "docs": "https://developers.notion.com/docs/mcp"},
    {"key": "linear", "name": "linear", "title": "Linear", "blurb": "Issues, projects and cycles.", "auth": "oauth",
     "transport": "http", "url": "https://mcp.linear.app/mcp", "docs": "https://linear.app/docs/mcp"},
    {"key": "atlassian", "name": "atlassian", "title": "Jira and Confluence", "blurb": "Tickets and pages in Atlassian.", "auth": "oauth",
     "transport": "http", "url": "https://mcp.atlassian.com/v1/mcp", "docs": "https://www.atlassian.com/platform/remote-mcp-server"},
    {"key": "sentry", "name": "sentry", "title": "Sentry", "blurb": "Errors and issues in your apps.", "auth": "oauth",
     "transport": "http", "url": "https://mcp.sentry.dev/mcp", "docs": "https://docs.sentry.io/product/sentry-mcp/"},
    {"key": "stripe", "name": "stripe", "title": "Stripe", "blurb": "Customers, payments and invoices.", "auth": "oauth",
     "transport": "http", "url": "https://mcp.stripe.com", "docs": "https://docs.stripe.com/mcp"},
    {"key": "canva", "name": "canva", "title": "Canva", "blurb": "Find and make designs.", "auth": "oauth",
     "transport": "http", "url": "https://mcp.canva.com/mcp", "docs": "https://www.canva.dev/docs/connect/canva-mcp-server-setup/"},
    {"key": "vercel", "name": "vercel", "title": "Vercel", "blurb": "Projects, deployments and logs.", "auth": "oauth",
     "transport": "http", "url": "https://mcp.vercel.com", "docs": "https://vercel.com/docs/mcp/vercel-mcp"},
    {"key": "huggingface", "name": "huggingface", "title": "Hugging Face", "blurb": "Models, datasets, papers and Spaces.", "auth": "oauth",
     "transport": "http", "url": "https://huggingface.co/mcp", "docs": "https://huggingface.co/settings/mcp"},
    {"key": "filesystem", "name": "files", "title": "Folder on this PC", "blurb": "Read and write files in one folder you choose.",
     "transport": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem"], "needs": "node",
     "folder": "Folder the bots may use", "docs": "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem"},
    {"key": "fetch", "name": "fetch", "title": "Fetch", "blurb": "Read any web page as clean text.",
     "transport": "stdio", "command": "uvx", "args": ["mcp-server-fetch"], "needs": "uv",
     "docs": "https://github.com/modelcontextprotocol/servers/tree/main/src/fetch"},
    {"key": "time", "name": "time", "title": "Time", "blurb": "Current time and time zone conversions.",
     "transport": "stdio", "command": "uvx", "args": ["mcp-server-time"], "needs": "uv",
     "docs": "https://github.com/modelcontextprotocol/servers/tree/main/src/time"},
    {"key": "memory", "name": "knowledge", "title": "Knowledge graph", "blurb": "A shared memory of people, places and facts.",
     "transport": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-memory"], "needs": "node",
     "docs": "https://github.com/modelcontextprotocol/servers/tree/main/src/memory"},
    {"key": "thinking", "name": "thinking", "title": "Sequential thinking", "blurb": "Step-by-step planning for hard problems.",
     "transport": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-sequential-thinking"], "needs": "node",
     "docs": "https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking"},
]
NEEDS = {"node": ("npx", "Node.js", "https://nodejs.org"), "uv": ("uvx", "uv", "https://docs.astral.sh/uv/"),
         "gh": ("gh", "GitHub CLI", "https://cli.github.com")}


def _path() -> Path:
    return home() / "connectors.json"


def _load() -> list[dict[str, Any]]:
    try:
        data = json.loads(_path().read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (OSError, ValueError):
        return []


def _save(items: list[dict[str, Any]]) -> None:
    _path().write_text(json.dumps(items, indent=2), encoding="utf-8")


def _secret(name: str, key: str) -> str:
    return get_secret(user_dir(), SERVICE, f"{name}/{key}") or ""


def _has(program: str) -> bool:
    return shutil.which(program) is not None


def _public(c: dict[str, Any]) -> dict[str, Any]:
    """What the app sees: never a key or token, only whether each is set."""
    out = {k: v for k, v in c.items() if k != "env"}
    out["secrets"] = [{"key": k, "set": bool(_secret(c["name"], k))} for k in c.get("secretKeys", [])]
    out["token"] = bool(_secret(c["name"], "token")) if c.get("transport") == "http" else False
    out.pop("oauth", None)
    auth = c.get("auth", "")
    out["auth"] = auth
    out["signedIn"] = bool(_tokens(c).get("access")) if auth == "oauth" else bool(_gh_token()) if auth == "gh" else True
    prog = c.get("command", "")
    out["ready"] = c.get("transport") == "http" or _has(prog)
    return out


# ---- signing in ----
_pending: dict[str, dict[str, Any]] = {}
_lock = threading.Lock()


def _tokens(c: dict[str, Any]) -> dict[str, Any]:
    try:
        return json.loads(_secret(c["name"], "oauth") or "{}")
    except ValueError:
        return {}


def _save_tokens(name: str, tokens: dict[str, Any]) -> None:
    set_secret(user_dir(), SERVICE, f"{name}/oauth", json.dumps(tokens))


_GH: dict[str, Any] = {"at": 0.0, "token": ""}


def _gh_token() -> str:
    """Your GitHub CLI sign-in (`gh auth login`), read from gh itself; cached for a few minutes."""
    if time.time() - _GH["at"] < 300:
        return _GH["token"]
    exe = shutil.which("gh")
    token = ""
    if exe:
        from ..proc import NO_WINDOW
        try:
            r = subprocess.run([exe, "auth", "token"], capture_output=True, text=True, timeout=15, stdin=subprocess.DEVNULL, **NO_WINDOW)
            token = r.stdout.strip() if r.returncode == 0 else ""
        except (OSError, subprocess.SubprocessError):
            token = ""
    _GH.update({"at": time.time(), "token": token})
    return token


def sign_in(name: str, redirect: str) -> dict[str, Any]:
    """Start signing in: returns the service's own sign-in page to open in the browser."""
    items = _load()
    c = next((x for x in items if x["name"] == name), None)
    if c is None:
        raise BotError("Unknown connector.")
    if c.get("transport") != "http":
        raise BotError("This connector runs on this computer and needs no sign-in.")
    if c.get("auth") == "gh":
        _GH["at"] = 0.0
        if not _gh_token():
            raise BotError("Sign in to the GitHub CLI first: run gh auth login in a terminal, then try again.")
        return {"signedIn": True}
    try:
        info = oauth.discover(c["url"])
        if info is None:
            c["auth"] = ""
            _save(items)
            return {"signedIn": True}  # this server does not ask for sign-in
        reg = c.get("oauth") or {}
        if reg.get("redirect") != redirect or reg.get("register") != info.get("register") or not reg.get("client_id"):
            app = oauth.register(info, redirect)
            reg = {"client_id": app["client_id"], "redirect": redirect, "register": info.get("register", "")}
            if app["client_secret"]:
                set_secret(user_dir(), SERVICE, f"{name}/client_secret", app["client_secret"])
        c["oauth"] = {**reg, "info": info}
        c["auth"] = "oauth"
        _save(items)
    except oauth.OAuthError as e:
        raise BotError(str(e)) from None
    verifier, challenge = oauth.pkce()
    state = secrets.token_urlsafe(24)
    with _lock:
        for k in [k for k, v in _pending.items() if v["until"] < time.time()]:
            _pending.pop(k, None)
        _pending[state] = {"name": name, "verifier": verifier, "redirect": redirect, "until": time.time() + oauth.PENDING_TTL}
    return {"url": oauth.authorize_url(info, reg["client_id"], redirect, state, challenge)}


def finish_sign_in(state: str, code: str) -> dict[str, Any]:
    with _lock:
        p = _pending.pop(state, None)
    if not p or p["until"] < time.time():
        raise BotError("That sign-in is old or was not started here. Start it again from Mtrini Bots.")
    c = next((x for x in _load() if x["name"] == p["name"]), None)
    if c is None or not c.get("oauth"):
        raise BotError("That connector is gone.")
    app = {"client_id": c["oauth"]["client_id"], "client_secret": _secret(c["name"], "client_secret")}
    try:
        tokens = oauth.exchange(c["oauth"]["info"], app, code, p["verifier"], p["redirect"])
    except oauth.OAuthError as e:
        raise BotError(str(e)) from None
    _save_tokens(c["name"], tokens)
    return _public(c)


def sign_out(name: str) -> dict[str, Any]:
    c = next((x for x in _load() if x["name"] == name), None)
    if c is None:
        raise BotError("Unknown connector.")
    try:
        delete_secret(user_dir(), SERVICE, f"{name}/oauth")
    except Exception:
        pass
    return _public(c)


def _access(c: dict[str, Any]) -> str:
    """A fresh access token for a signed-in connector, refreshed when it is about to run out."""
    t = _tokens(c)
    if t.get("expires") and t["expires"] - 60 < time.time() and t.get("refresh") and c.get("oauth"):
        try:
            t = oauth.refresh(c["oauth"]["info"], {"client_id": c["oauth"]["client_id"], "client_secret": _secret(c["name"], "client_secret")}, t)
            _save_tokens(c["name"], t)
        except oauth.OAuthError:
            pass  # the server will say no, and the connector shows "Sign in again"
    return str(t.get("access") or "")


def catalog() -> list[dict[str, Any]]:
    have = {c.get("preset") for c in _load()}
    out = []
    for p in CATALOG:
        need = NEEDS.get(p.get("needs", ""))
        out.append({**p, "added": p["key"] in have, "available": need is None or _has(need[0]),
                    "needsName": need[1] if need else "", "needsUrl": need[2] if need else ""})
    return out


# ---- community connectors: the official MCP Registry ----
REGISTRY = "https://registry.modelcontextprotocol.io/v0/servers"


def _slug(text: str) -> str:
    import re
    s = re.sub(r"[^a-z0-9_-]+", "-", text.lower()).strip("-_")
    return re.sub(r"-{2,}", "-", s)[:40].strip("-_") or "connector"


def _community_item(server: dict[str, Any]) -> dict[str, Any] | None:
    """A registry entry as something you can add here: an online URL, or an npm/PyPI package run on this PC.
    Entries that need a pasted key or header are left out: connectors here sign in, or need nothing."""
    name = str(server.get("name") or "")
    title = str(server.get("title") or name.rsplit("/", 1)[-1].replace("-", " ").title())
    base = {"id": name, "title": title[:60], "description": " ".join(str(server.get("description") or "").split())[:240],
            "website": str(server.get("websiteUrl") or (server.get("repository") or {}).get("url") or ""),
            "name": _slug(name.rsplit("/", 1)[-1] or title)}
    for r in server.get("remotes") or []:
        url = str(r.get("url") or "")
        if r.get("type") == "streamable-http" and url.startswith("https://") and "{" not in url                 and not any(h.get("isRequired") for h in r.get("headers") or []):
            return {**base, "transport": "http", "url": url, "where": "Online"}
    for pk in server.get("packages") or []:
        reg, ident = pk.get("registryType") or pk.get("registry_type"), str(pk.get("identifier") or "")
        if any(v.get("isRequired") for v in pk.get("environmentVariables") or []) or not ident or pk.get("transport", {}).get("type", "stdio") != "stdio":
            continue
        if any(a.get("isRequired") for a in pk.get("packageArguments") or []):
            continue
        ver = str(pk.get("version") or "")
        if reg == "npm":
            return {**base, "transport": "stdio", "command": "npx", "args": ["-y", f"{ident}@{ver}" if ver else ident],
                    "where": "On this computer", "needs": "node"}
        if reg == "pypi":
            return {**base, "transport": "stdio", "command": "uvx", "args": [f"{ident}=={ver}" if ver else ident],
                    "where": "On this computer", "needs": "uv"}
    return None


def community(q: str = "", cursor: str = "", make=None) -> dict[str, Any]:
    """Search community MCP servers in the official MCP Registry. Only names and addresses are fetched."""
    import httpx
    params = {"limit": 40, "version": "latest"}
    if q.strip():
        params["search"] = q.strip()[:80]
    if cursor:
        params["cursor"] = cursor
    try:
        with (make or (lambda: httpx.Client(timeout=15, follow_redirects=True)))() as c:
            r = c.get(REGISTRY, params=params)
            r.raise_for_status()
            data = r.json()
    except (httpx.HTTPError, ValueError):
        raise BotError("Couldn't reach the MCP Registry. Check your connection and try again.") from None
    have = {c["name"] for c in _load()}
    out, seen = [], set()
    for e in data.get("servers") or []:
        item = _community_item(e.get("server") or e)
        if item and item["id"] not in seen:
            seen.add(item["id"])
            item["added"] = item["name"] in have
            if item.get("needs"):
                item["missing"] = "" if _has(NEEDS[item["needs"]][0]) else NEEDS[item["needs"]][1]
            out.append(item)
    return {"servers": out, "next": (data.get("metadata") or {}).get("nextCursor") or ""}


def listing() -> dict[str, Any]:
    return {"connectors": [_public(c) for c in _load()], "catalog": catalog()}


def _bots_value(v: Any) -> str | list[str]:
    if v in (None, "all"):
        return "all"
    if not isinstance(v, list):
        raise BotError("Pick which bots can use it.")
    ids = {b.id for b in list_bots()}
    return [str(x) for x in v if str(x) in ids]


def add(body: dict[str, Any]) -> dict[str, Any]:
    """Add a connector from the catalog (preset) or your own server, with its keys."""
    preset = next((p for p in CATALOG if p["key"] == body.get("preset")), None)
    base: dict[str, Any] = dict(preset) if preset else {}
    spec = {"name": body.get("name") or base.get("name", ""), "transport": body.get("transport") or base.get("transport", "stdio"),
            "command": body.get("command") or base.get("command", ""), "args": body.get("args") or list(base.get("args", [])),
            "url": body.get("url") or base.get("url", ""), "env": {}}
    if preset and preset.get("folder"):
        folder = str(body.get("folder") or "").strip()
        if not folder or not Path(folder).is_dir():
            raise BotError("Pick a folder that exists on this computer.")
        spec["args"] = [*spec["args"], folder]
    try:
        srv = mcp.validate_server(spec)
    except ValueError as e:
        raise BotError(str(e)) from None
    items = _load()
    if any(c["name"] == srv["name"] for c in items):
        raise BotError(f'There is already a connector called "{srv["name"]}".')
    secrets = {str(k).strip(): str(v) for k, v in (body.get("secrets") or {}).items() if str(k).strip()}
    wanted = [s["key"] for s in base.get("secrets", [])]
    missing = [k for k in wanted if not secrets.get(k, "").strip()]
    if missing:
        raise BotError(f"Add the {', '.join(missing)} first.")
    token = str(body.get("token") or "").strip() if srv["transport"] == "http" else ""
    if preset and preset.get("token") and not token:
        raise BotError(f"Add your {preset['token']} first.")
    keys = sorted(set(wanted) | set(secrets))
    for k in keys:
        if secrets.get(k):
            set_secret(user_dir(), SERVICE, f"{srv['name']}/{k}", secrets[k].strip())
    if token:
        set_secret(user_dir(), SERVICE, f"{srv['name']}/token", token)
    if base.get("needs") and not _has(NEEDS[base["needs"]][0]):
        raise BotError(f"{base['title']} needs {NEEDS[base['needs']][1]} on this computer first.")
    entry = {**{k: v for k, v in srv.items() if k != "env"}, "env": {}, "secretKeys": keys, "preset": base.get("key", ""), "auth": base.get("auth", ""),
             "title": base.get("title") or str(body.get("title") or srv["name"]), "bots": _bots_value(body.get("bots"))}
    items.append(entry)
    _save(items)
    return _public(entry)


def import_json(text: str, bots_value: Any = None) -> dict[str, Any]:
    """Paste a config from Claude Desktop, Cursor or Mtrini Workspace: {"mcpServers": {...}}. Every env value is a secret."""
    try:
        data = json.loads(text)
    except ValueError:
        raise BotError("That is not JSON. Paste the whole config, starting with {.") from None
    valid, errors = mcp.from_json_shape(data)
    added = []
    for srv in valid:
        env = srv.get("env") or {}
        try:
            added.append(add({"name": srv["name"], "transport": srv["transport"], "command": srv.get("command"), "args": srv.get("args"),
                              "url": srv.get("url"), "secrets": env, "bots": bots_value}))
        except BotError as e:
            errors.append(f"{srv['name']}: {e}")
    return {"added": added, "errors": errors}


def update(name: str, patch: dict[str, Any]) -> dict[str, Any]:
    items = _load()
    c = next((x for x in items if x["name"] == name), None)
    if c is None:
        raise BotError("Unknown connector.")
    if "enabled" in patch:
        c["enabled"] = bool(patch["enabled"])
    if "bots" in patch:
        c["bots"] = _bots_value(patch["bots"])
    if patch.get("bot"):  # switch it on or off for one bot
        everyone = [x.id for x in list_bots()]
        have = everyone if c.get("bots") == "all" else [x for x in (c.get("bots") or []) if x in everyone]
        have = [x for x in have if x != patch["bot"]] + ([str(patch["bot"])] if patch.get("on") else [])
        c["bots"] = "all" if set(have) >= set(everyone) else [x for x in everyone if x in have]
    for k, v in (patch.get("secrets") or {}).items():
        if k in c.get("secretKeys", []) and str(v).strip():
            set_secret(user_dir(), SERVICE, f"{name}/{k}", str(v).strip())
    if c.get("transport") == "http" and str(patch.get("token") or "").strip():
        set_secret(user_dir(), SERVICE, f"{name}/token", str(patch["token"]).strip())
    _save(items)
    return _public(c)


def remove(name: str) -> None:
    items = _load()
    c = next((x for x in items if x["name"] == name), None)
    if c is None:
        return
    for k in [*c.get("secretKeys", []), "token", "oauth", "client_secret"]:
        try:
            delete_secret(user_dir(), SERVICE, f"{name}/{k}")
        except Exception:
            pass
    _save([x for x in items if x["name"] != name])


def _runnable(c: dict[str, Any]) -> dict[str, Any]:
    """The server as the MCP client runs it, keys filled in from the keychain."""
    if c.get("transport") == "http":
        auth = c.get("auth")
        token = _access(c) if auth == "oauth" else _gh_token() if auth == "gh" else _secret(c["name"], "token")
        return {"name": c["name"], "transport": "http", "url": c["url"], "enabled": True, "token": token}
    env = {**(c.get("env") or {}), **{k: _secret(c["name"], k) for k in c.get("secretKeys", [])}}
    return {"name": c["name"], "transport": "stdio", "command": shutil.which(c["command"]) or c["command"],
            "args": c.get("args", []), "env": {k: v for k, v in env.items() if v}, "enabled": True}


def for_bot(bid: str) -> list[dict[str, Any]]:
    return [_runnable(c) for c in _load() if c.get("enabled", True) and (c.get("bots") == "all" or bid in (c.get("bots") or []))]


def for_root(root: Path) -> list[dict[str, Any]]:
    """MCP source hook: a bot's turn runs in its files folder; give it the connectors switched on for it."""
    try:
        root = Path(root).resolve()
        if root.name != "files" or root.parent.parent != home().resolve():
            return []
        bid = root.parent.name
        return for_bot(bid) if files_dir(bid).resolve() == root else []
    except (OSError, BotError):
        return []


async def test(name: str) -> dict[str, Any]:
    """Start the server once and list its tools, so you know it works before a bot needs it."""
    c = next((x for x in _load() if x["name"] == name), None)
    if c is None:
        raise BotError("Unknown connector.")
    if c.get("transport") != "http" and not _has(c.get("command", "")):
        raise BotError(f"{c.get('command')} is not installed on this computer.")
    if c.get("auth") == "oauth" and not _tokens(c).get("access"):
        return {"tools": [], "error": "Not signed in yet."}
    if c.get("auth") == "gh" and not _gh_token():
        return {"tools": [], "error": "Sign in to the GitHub CLI first: run gh auth login in a terminal."}
    _, tools, error = await mcp._server_tools(home(), _runnable(c))
    if "401" in error or "Unauthorized" in error:
        error = "The service said no: sign in again."
    return {"tools": [{"name": t["name"], "description": str(t.get("description") or "")[:200]} for t in tools], "error": error}


def register() -> None:
    if for_root not in mcp.SOURCES:
        mcp.SOURCES.append(for_root)
