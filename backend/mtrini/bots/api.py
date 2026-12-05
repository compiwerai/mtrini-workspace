"""HTTP API for Mtrini Bots (mounted under /api/bots)."""
from __future__ import annotations

import asyncio
import json
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, StreamingResponse
from pydantic import BaseModel

from .. import bots, memory
from .. import browser as br
from . import (
    agents,
    attachments,
    background,
    connectors,
    crew,
    firstrun,
    logosynth,
    routines,
    runner,
    share,
    skills,
    telegram,
    terminal,
)

router = APIRouter(prefix="/api/bots")
connectors.register()  # bots get their connectors through the MCP client
crew.register()  # and each other, as the "crew" connector
agents.register()  # Hermes and your own agents, as brains for bots
logosynth.register()  # Compiwer AI's free API, as a main provider
terminal.register()  # each bot's command setting: ask, in its own folder, or everything


def _fail(e: Exception) -> HTTPException:
    return HTTPException(400, str(e))


def _view(bot: bots.Bot) -> dict[str, Any]:
    from ..providers import agent_cli

    items = bots.inbox(bot.id)
    return {**bot.public(), "state": runner.state(bot.id), "busy": runner.busy(bot.id),
            "agentCli": bot.provider in agent_cli.CLIS,  # runs its own agent: Mtrini's approvals do not apply
            "folder": str(bots.files_dir(bot.id)), "routines": len(routines.load(bot.id)),
            "unread": sum(1 for it in items if not it.get("read")),
            "waiting": sum(1 for it in items if it.get("kind") == "approval" and it.get("state") == "pending")}


class BotBody(BaseModel):
    name: str = ""
    role: str = ""
    instructions: str = ""
    provider: str = "free"
    model: str = ""
    effort: str = "off"
    color: str = ""
    mascot: str = ""
    template: str = ""


class BotPatch(BaseModel):
    name: str | None = None
    role: str | None = None
    instructions: str | None = None
    provider: str | None = None
    model: str | None = None
    effort: str | None = None
    color: str | None = None
    mascot: str | None = None
    paused: bool | None = None
    crew: bool | None = None  # may ask the other bots for help
    commands: str | None = None  # ask | folder | all


@router.get("")
def list_bots():
    return {"bots": [_view(b) for b in bots.list_bots()], "unread": bots.unread(),
            "browser": br.find_browser() is not None, "colors": bots.COLORS, "mascots": bots.MASCOTS}


@router.get("/folders")
def folders():
    """Folders people often watch, for one click in the routine editor (those that exist on this computer)."""
    from pathlib import Path
    home = Path.home()
    out = [{"name": n, "path": str(home / n)} for n in ("Downloads", "Desktop", "Documents") if (home / n).is_dir()]
    return {"folders": out}


@router.get("/templates")
def templates():
    return {"templates": [{k: t[k] for k in ("key", "name", "role", "instructions", "mascot")}
                          | {"routines": [r["title"] for r in t["routines"]]} for t in bots.TEMPLATES]}


@router.post("")
def create(body: BotBody):
    tpl = next((t for t in bots.TEMPLATES if t["key"] == body.template), None)
    try:
        bot = bots.create(body.name or (tpl or {}).get("name", ""), body.role or (tpl or {}).get("role", ""),
                          body.instructions or (tpl or {}).get("instructions", ""), body.provider, body.model,
                          body.effort, body.color, body.mascot or (tpl or {}).get("mascot", ""))
        for r in (tpl or {}).get("routines", []):
            routines.upsert(bot.id, r)
    except bots.BotError as e:
        raise _fail(e) from None
    runner.publish({"type": "bots"})
    return _view(bot)


# ---- inbox, events and Telegram come before /{bid} so their paths are not read as a bot id ----
@router.get("/inbox")
def inbox():
    names = {b.id: {"name": b.name, "color": b.color, "mascot": b.mascot} for b in bots.list_bots()}
    return {"items": [{**it, "botName": names.get(it.get("bot"), {}).get("name", "Bot"),
                       "botColor": names.get(it.get("bot"), {}).get("color", ""),
                       "botMascot": names.get(it.get("bot"), {}).get("mascot", "")} for it in bots.inbox()],
            "unread": bots.unread()}


class ReadBody(BaseModel):
    read: bool = True


@router.post("/inbox/read-all")
def inbox_read_all():
    for it in bots.inbox():
        if not it.get("read") and not (it.get("kind") == "approval" and it.get("state") == "pending"):
            bots.update_item(it["bot"], it["id"], {"read": True})
    return {"unread": bots.unread()}


@router.post("/inbox/clear")
def inbox_clear():
    return {"removed": bots.clear_inbox(), "unread": bots.unread()}


@router.post("/inbox/{bid}/{iid}/read")
def inbox_read(bid: str, iid: str, body: ReadBody):
    try:
        return bots.update_item(bid, iid, {"read": body.read})
    except bots.BotError as e:
        raise _fail(e) from None


class ResolveBody(BaseModel):
    decision: str


@router.post("/inbox/{bid}/{iid}/resolve")
async def inbox_resolve(bid: str, iid: str, body: ResolveBody):
    try:
        return await runner.resolve(bid, iid, body.decision)
    except bots.BotError as e:
        raise _fail(e) from None


@router.get("/events")
async def events():
    q = runner.subscribe()

    async def gen():
        try:
            yield "data: " + json.dumps({"type": "hello"}) + "\n\n"
            while True:
                try:
                    ev = await asyncio.wait_for(q.get(), 15)
                    yield "data: " + json.dumps(ev, default=str) + "\n\n"
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            runner.unsubscribe(q)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


class TelegramBody(BaseModel):
    token: str = ""
    defaultBot: str = ""


@router.get("/telegram")
def telegram_status():
    return telegram.status()


@router.post("/telegram")
async def telegram_connect(body: TelegramBody):
    try:
        if body.token:
            return await telegram.connect(body.token)
        if body.defaultBot:
            return telegram.set_default(body.defaultBot)
    except bots.BotError as e:
        raise _fail(e) from None
    return telegram.status()


@router.delete("/telegram")
def telegram_disconnect():
    return telegram.disconnect()


class BackgroundBody(BaseModel):
    keepRunning: bool | None = None
    autostart: bool | None = None


@router.get("/background")
def background_status():
    return background.status()


@router.post("/background")
def background_save(body: BackgroundBody):
    try:
        return background.save(body.keepRunning, body.autostart)
    except bots.BotError as e:
        raise _fail(e) from None


@router.post("/background/quit")
async def background_quit():
    """Stop every bot and close the app, window or not. Only the desktop app can be quit this way."""
    if not background.in_desktop_app():
        raise HTTPException(400, "Only the desktop app can be quit from here.")
    import os

    runner.stop_scheduler()
    await br.close_all()
    asyncio.get_running_loop().call_later(0.4, os._exit, 0)
    return {"ok": True}


# ---- first run, cards, recipes ----
@router.get("/first-run")
def first_run():
    return firstrun.status()


@router.post("/first-run/start")
async def first_run_start():  # async: the turn is started on the server's event loop
    return firstrun.start()


@router.post("/first-run/seen")
def first_run_seen():
    return firstrun.seen()


class CardBody(BaseModel):
    png: str
    name: str = ""


@router.post("/cards")
def card_save(body: CardBody):
    try:
        p = share.save_card(body.png, body.name)
    except bots.BotError as e:
        raise _fail(e) from None
    return {"path": str(p), "folder": str(p.parent)}


class PathBody(BaseModel):
    path: str


@router.post("/reveal")
def reveal(body: PathBody):
    try:
        share.reveal(body.path)
    except bots.BotError as e:
        raise _fail(e) from None
    return {"ok": True}


class UrlBody(BaseModel):
    url: str


@router.post("/open")
def open_link(body: UrlBody):
    try:
        share.open_url(body.url)
    except bots.BotError as e:
        raise _fail(e) from None
    return {"ok": True}


class RecipeBody(BaseModel):
    text: str


@router.post("/recipes/preview")
def recipe_preview(body: RecipeBody):
    try:
        return {"recipe": share.parse(body.text)}
    except bots.BotError as e:
        raise _fail(e) from None


@router.post("/recipes/import")
def recipe_import(body: RecipeBody):
    try:
        bot = share.import_recipe(body.text)
    except bots.BotError as e:
        raise _fail(e) from None
    runner.publish({"type": "bots"})
    return _view(bot)


# ---- one bot ----
def _bot(bid: str) -> bots.Bot:
    try:
        return bots.get(bid)
    except bots.BotError:
        raise HTTPException(404, "Unknown bot.") from None


# ---- connectors: MCP servers for your bots ----
@router.get("/connectors")
def connectors_list():
    return connectors.listing()


@router.post("/connectors")
def connectors_add(body: dict):
    try:
        return connectors.add(body)
    except bots.BotError as e:
        raise _fail(e) from None


@router.post("/connectors/import")
def connectors_import(body: dict):
    try:
        return connectors.import_json(str(body.get("text") or ""), body.get("bots"))
    except bots.BotError as e:
        raise _fail(e) from None


@router.get("/connectors/community")
def connectors_community(q: str = "", cursor: str = ""):
    try:
        return connectors.community(q, cursor)
    except bots.BotError as e:
        raise _fail(e) from None


# ---- skills: instructions a bot follows for one kind of job ----
@router.get("/skills")
def skills_list():
    return skills.listing()


@router.post("/skills")
def skills_add(body: dict):
    try:
        return skills.add(body)
    except bots.BotError as e:
        raise _fail(e) from None


@router.post("/skills/github")
def skills_github(body: dict):
    try:
        return skills.public(skills.find(str(body.get("url") or "")))
    except bots.BotError as e:
        raise _fail(e) from None


@router.post("/skills/github/install")
def skills_github_install(body: dict):
    try:
        return skills.install(str(body.get("url") or ""), [str(n) for n in body.get("names") or []], body.get("bots"))
    except bots.BotError as e:
        raise _fail(e) from None


@router.get("/skills/{name}")
def skills_read(name: str):
    try:
        return skills.read(name)
    except bots.BotError as e:
        raise _fail(e) from None


@router.patch("/skills/{name}")
def skills_update(name: str, body: dict):
    try:
        return skills.update(name, body)
    except bots.BotError as e:
        raise _fail(e) from None


@router.delete("/skills/{name}")
def skills_remove(name: str):
    try:
        return skills.remove(name)
    except bots.BotError as e:
        raise _fail(e) from None


# ---- Logosynth: a free key in one click ----
@router.get("/logosynth")
def logosynth_status():
    return logosynth.status()


@router.post("/logosynth/key")
def logosynth_key(body: dict | None = None):
    try:
        given = str((body or {}).get("key") or "")
        return logosynth.save_key(given) if given else logosynth.get_free_key()
    except bots.BotError as e:
        raise _fail(e) from None


# ---- agents: the ones on this computer, and Mtrini Bots as an MCP server for them ----
@router.get("/agents")
def agents_list(request: Request):
    return {**agents.listing(), "mcpUrl": str(request.base_url).rstrip("/") + "/api/bots/mcp"}


@router.post("/agents")
def agents_add(body: dict):
    try:
        return agents.add(body)
    except bots.BotError as e:
        raise _fail(e) from None


@router.delete("/agents/{aid}")
def agents_remove(aid: str):
    agents.remove(aid)
    return {"ok": True}


@router.post("/agents/claude-code/link")
def agents_link_claude(request: Request):
    try:
        return agents.link_claude(str(request.base_url).rstrip("/") + "/api/bots/mcp")
    except bots.BotError as e:
        raise _fail(e) from None


@router.post("/mcp")
async def mcp_endpoint(request: Request):
    """Mtrini Bots as an MCP server (streamable HTTP, JSON responses): list_bots and ask_bot."""
    from fastapi.responses import JSONResponse, Response
    try:
        msg = await request.json()
    except ValueError:
        return JSONResponse({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}, status_code=400)
    who = crew.caller(request.headers.get("authorization", ""))  # one of the user's bots, or empty
    if isinstance(msg, list):
        out = [r for r in [await agents.mcp_rpc(m, who) for m in msg if isinstance(m, dict)] if r]
        return JSONResponse(out) if out else Response(status_code=202)
    r = await agents.mcp_rpc(msg if isinstance(msg, dict) else {}, who)
    return JSONResponse(r) if r else Response(status_code=202)


@router.get("/mcp")
def mcp_get():
    from fastapi.responses import Response
    return Response(status_code=405, headers={"Allow": "POST"})


@router.get("/connectors/callback", response_class=HTMLResponse)
def connectors_callback(state: str = "", code: str = "", error: str = "", error_description: str = ""):
    """The service sends you back here after you sign in on its page."""
    import html as _html
    if error:
        title, text = "Not connected", error_description or error
    else:
        try:
            c = connectors.finish_sign_in(state, code)
            title, text = f"Connected to {c['title']}", "You can close this tab and go back to Mtrini Bots."
            runner.publish({"type": "connectors"})
        except bots.BotError as e:
            title, text = "Not connected", str(e)
    return HTMLResponse(f"""<!doctype html><meta charset="utf-8"><title>{_html.escape(title)}</title>
<body style="font:15px/22px system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#fafafa;color:#111">
<div style="text-align:center"><h1 style="font-size:20px;font-weight:600;margin:0 0 8px">{_html.escape(title)}</h1>
<p style="margin:0;color:#555">{_html.escape(text)}</p></div><script>setTimeout(()=>window.close(),2500)</script></body>""")


@router.post("/connectors/{name}/signin")
def connectors_signin(name: str, request: Request):
    import webbrowser
    redirect = str(request.base_url).rstrip("/") + "/api/bots/connectors/callback"
    try:
        out = connectors.sign_in(name, redirect)
    except bots.BotError as e:
        raise _fail(e) from None
    if out.get("url"):
        try:
            webbrowser.open(out["url"])
        except Exception:
            pass  # the app shows the link too
    return out


@router.post("/connectors/{name}/signout")
def connectors_signout(name: str):
    try:
        return connectors.sign_out(name)
    except bots.BotError as e:
        raise _fail(e) from None


@router.patch("/connectors/{name}")
def connectors_update(name: str, body: dict):
    try:
        return connectors.update(name, body)
    except bots.BotError as e:
        raise _fail(e) from None


@router.delete("/connectors/{name}")
def connectors_remove(name: str):
    connectors.remove(name)
    return {"ok": True}


@router.post("/connectors/{name}/test")
async def connectors_test(name: str):
    try:
        return await connectors.test(name)
    except bots.BotError as e:
        raise _fail(e) from None


@router.get("/{bid}")
def get_bot(bid: str):
    return _view(_bot(bid))


@router.patch("/{bid}")
def patch_bot(bid: str, body: BotPatch):
    _bot(bid)
    try:
        bot = bots.update(bid, body.model_dump(exclude_none=True))
    except bots.BotError as e:
        raise _fail(e) from None
    runner.publish({"type": "bots"})
    return _view(bot)


@router.delete("/{bid}")
async def delete_bot(bid: str):
    _bot(bid)
    await runner.stop(bid)
    try:
        await br.for_root(bots.files_dir(bid)).stop()
    except Exception:  # noqa: BLE001
        pass
    bots.delete(bid)
    runner.publish({"type": "bots"})
    return {"ok": True}


@router.get("/{bid}/conversation")
def conversation(bid: str):
    _bot(bid)
    return {"messages": bots.conversation(bid), "state": runner.state(bid), "busy": runner.busy(bid)}


class MessageBody(BaseModel):
    text: str = ""
    files: list[dict[str, str]] = []  # [{name, mime, data(base64)}]


@router.post("/{bid}/message")
async def message(bid: str, body: MessageBody):
    bot = _bot(bid)
    text = body.text.strip()
    if not text and not body.files:
        raise HTTPException(400, "Write a message first.")
    if bot.paused:
        raise HTTPException(400, f"{bot.name} is paused. Resume it first.")
    if runner.busy(bid):
        raise HTTPException(409, f"{bot.name} is still working. Wait, or stop it first.")
    try:
        files = attachments.save(bid, body.files) if body.files else []
    except bots.BotError as e:
        raise _fail(e) from None
    text = text or ("Have a look at this." if len(files) == 1 else "Have a look at these.")
    runner.start_turn(bid, text[:20000], "chat", files=files)
    return {"ok": True}


# ---- past chats ----
@router.get("/{bid}/chats")
def chats_list(bid: str, q: str = ""):
    _bot(bid)
    return {"chats": bots.chats(bid), "hits": bots.search_chats(bid, q) if q.strip() else []}


@router.get("/{bid}/chats/{n}")
def chats_get(bid: str, n: int):
    _bot(bid)
    try:
        return {"messages": bots.chat(bid, n)}
    except bots.BotError as e:
        raise _fail(e) from None


@router.post("/{bid}/chats/{n}/open")
async def chats_open(bid: str, n: int):
    _bot(bid)
    if runner.busy(bid):
        raise HTTPException(409, "Wait until the bot has finished, or stop it first.")
    try:
        bot = bots.open_chat(bid, n)
    except bots.BotError as e:
        raise _fail(e) from None
    runner.publish({"type": "bots"})
    return _view(bot)


@router.delete("/{bid}/chats/{n}")
def chats_delete(bid: str, n: int):
    _bot(bid)
    try:
        bots.delete_chat(bid, n)
    except bots.BotError as e:
        raise _fail(e) from None
    return {"chats": bots.chats(bid)}


@router.post("/{bid}/stop")
async def stop(bid: str):
    _bot(bid)
    return {"stopped": await runner.stop(bid)}


@router.post("/{bid}/new-conversation")
async def new_conversation(bid: str):
    _bot(bid)
    await runner.stop(bid)
    bot = bots.new_conversation(bid)
    runner.publish({"type": "bots"})
    return _view(bot)


class MemoryBody(BaseModel):
    text: str


@router.get("/{bid}/memory")
def memory_get(bid: str):
    _bot(bid)
    root = bots.files_dir(bid)
    return {"text": memory.read(root, "project"), "path": str(memory.path(root, "project"))}


@router.put("/{bid}/memory")
def memory_put(bid: str, body: MemoryBody):
    _bot(bid)
    if memory.SECRET.search(body.text):
        raise HTTPException(400, "That looks like it holds a secret (a key, token or password). Remove it first.")
    memory.write(bots.files_dir(bid), "project", body.text[:40000])
    return {"ok": True}


class RoutineBody(BaseModel):
    id: str | None = None
    title: str = ""
    prompt: str = ""
    kind: str = "daily"
    time: str = "09:00"
    minutes: int = 60
    days: list[int] = []
    enabled: bool = True
    folder: str = ""  # kind "folder": the folder to watch
    pattern: str = ""  # and, optionally, which files (*.pdf)


# ---- what a bot may do without asking: the rules "Always allow" saved ----
@router.get("/{bid}/rules")
def rules_list(bid: str):
    from ..agent import permissions
    try:
        return {"rules": permissions.load_rules(bots.files_dir(bots.get(bid).id))}
    except bots.BotError as e:
        raise _fail(e) from None


@router.post("/{bid}/rules/remove")
def rules_remove(bid: str, body: dict):
    from ..agent import permissions
    try:
        root = bots.files_dir(bots.get(bid).id)
    except bots.BotError as e:
        raise _fail(e) from None
    rule = str(body.get("rule") or "")
    permissions.save_rules(root, [r for r in permissions.load_rules(root) if r != rule] if rule != "*" else [])
    return {"rules": permissions.load_rules(root)}


@router.get("/{bid}/routines")
def routines_list(bid: str):
    _bot(bid)
    return {"routines": routines.load(bid)}


@router.post("/{bid}/routines")
def routines_save(bid: str, body: RoutineBody):
    _bot(bid)
    try:
        return routines.upsert(bid, body.model_dump())
    except bots.BotError as e:
        raise _fail(e) from None


@router.delete("/{bid}/routines/{rid}")
def routines_delete(bid: str, rid: str):
    _bot(bid)
    return {"ok": routines.remove(bid, rid)}


@router.post("/{bid}/routines/{rid}/run")
async def routines_run(bid: str, rid: str):
    bot = _bot(bid)
    try:
        r = routines.get(bid, rid)
    except bots.BotError as e:
        raise _fail(e) from None
    if runner.busy(bid):
        raise HTTPException(409, f"{bot.name} is still working. Wait, or stop it first.")
    runner.start_turn(bid, r["prompt"], "routine", r)
    return {"ok": True}


@router.get("/{bid}/files")
def files(bid: str):
    _bot(bid)
    root = bots.files_dir(bid)
    out = []
    for p in sorted(root.rglob("*")):
        rel = p.relative_to(root)
        if rel.parts and rel.parts[0] == ".mtrini" or not p.is_file():
            continue
        st = p.stat()
        out.append({"path": rel.as_posix(), "size": st.st_size, "modified": st.st_mtime})
        if len(out) >= 300:
            break
    return {"files": out, "folder": str(root)}


@router.get("/{bid}/file")
def file(bid: str, path: str):
    _bot(bid)
    root = bots.files_dir(bid).resolve()
    p = (root / path).resolve()
    if root not in p.parents or not p.is_file() or ".mtrini" in p.relative_to(root).parts:
        raise HTTPException(404, "No such file.")
    data = p.read_bytes()[:200_000]
    try:
        return {"path": path, "text": data.decode("utf-8")}
    except UnicodeDecodeError:
        return {"path": path, "text": "", "binary": True}


IMAGE_EXT = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif"}


@router.get("/{bid}/image")
def image(bid: str, path: str):
    """An image from the bot's folder (a picture you attached), for the chat to show."""
    from fastapi.responses import FileResponse
    _bot(bid)
    root = bots.files_dir(bid).resolve()
    p = (root / path).resolve()
    if root not in p.parents or not p.is_file() or ".mtrini" in p.relative_to(root).parts or p.suffix.lower() not in IMAGE_EXT:
        raise HTTPException(404, "No such image.")
    return FileResponse(str(p), media_type=IMAGE_EXT[p.suffix.lower()], headers={"Cache-Control": "private, max-age=3600"})


# ---- the Terminal tab: what the bot ran, and commands you run in its folder ----
@router.get("/{bid}/terminal")
def terminal_get(bid: str):
    _bot(bid)
    return {"entries": terminal.history(bid), "running": terminal.running(bid), "folder": str(bots.files_dir(bid))}


class CommandBody(BaseModel):
    command: str


@router.post("/{bid}/terminal")
async def terminal_run(bid: str, body: CommandBody):
    _bot(bid)
    if terminal.running(bid):
        raise HTTPException(409, "A command is still running here. Stop it first.")
    if not body.command.strip():
        raise HTTPException(400, "Type a command first.")

    async def go() -> None:
        try:
            await terminal.run(bid, body.command[:4000], runner.publish)
        except bots.BotError as e:
            runner.publish({"type": "terminal", "bot": bid, "error": str(e)})

    asyncio.get_running_loop().create_task(go())
    return {"ok": True}


@router.post("/{bid}/terminal/stop")
async def terminal_stop(bid: str):
    _bot(bid)
    return {"stopped": await terminal.stop(bid)}


@router.delete("/{bid}/terminal")
def terminal_clear(bid: str):
    _bot(bid)
    terminal.clear(bid)
    return {"entries": []}


@router.get("/{bid}/browser")
def browser_status(bid: str):
    _bot(bid)
    return br.status(bots.files_dir(bid))


@router.post("/{bid}/browser/show")
async def browser_show(bid: str):
    _bot(bid)
    try:
        await br.for_root(bots.files_dir(bid)).show()
    except br.BrowserError as e:
        raise _fail(e) from None
    return br.status(bots.files_dir(bid))


@router.post("/{bid}/browser/hide")
async def browser_hide(bid: str):
    _bot(bid)
    b = br.for_root(bots.files_dir(bid))
    try:
        await b.stop()  # the sign-ins are in the profile; the hidden browser starts again when the bot needs it
    except Exception:  # noqa: BLE001
        pass
    return br.status(bots.files_dir(bid))


@router.get("/{bid}/browser/frame")
async def browser_frame(bid: str):
    """What the bot's browser shows now, for the live view in the app."""
    _bot(bid)
    b = br.for_root(bots.files_dir(bid))
    if not b.running() or b.ws is None:
        return {"open": False}
    try:
        return {"open": True, **await b.frame()}
    except br.BrowserError:
        return {"open": False}


class BrowserInput(BaseModel):
    type: str
    x: float = 0
    y: float = 0
    dy: float = 0
    text: str = ""
    key: str = ""
    url: str = ""
    shift: bool = False
    ctrl: bool = False
    alt: bool = False
    meta: bool = False


@router.post("/{bid}/browser/input")
async def browser_input(bid: str, body: BrowserInput):
    """The user's own click, typing or address in the live view."""
    _bot(bid)
    try:
        await br.for_root(bots.files_dir(bid)).user_input(body.model_dump())
    except br.BrowserError as e:
        raise _fail(e) from None
    return {"ok": True}


@router.get("/{bid}/recipe")
def recipe(bid: str):
    _bot(bid)
    r = share.recipe(bid)
    return {"recipe": r, "link": share.link(r)}


@router.post("/{bid}/recipe/save")
def recipe_save(bid: str):
    _bot(bid)
    p = share.save_recipe(bid)
    return {"path": str(p), "folder": str(p.parent)}
