"""Agents: the coding and assistant agents on this computer, as bots' brains, and Mtrini Bots as a tool for them.

Two directions, in one window:
- A bot can run on an agent you already use: Claude Code, Codex, Gemini CLI, OpenCode (its free models), Hermes
  Agent, or any program that reads a prompt on stdin and prints an answer. Each runs as you, signed in by you,
  under its own terms; Mtrini only starts it in the bot's folder and reads what it prints.
- Claude Code (or any MCP client) can talk to your bots: Mtrini Bots serves an MCP endpoint with two tools,
  list_bots and ask_bot.

These agents are added to the agent list of this app only (the Mtrini Bots process); Mtrini Workspace keeps its own.
"""
from __future__ import annotations

import asyncio
import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

from ..providers import agent_cli
from . import BotError, home

# ---- Hermes Agent (Nous Research): `hermes chat --oneshot --query-file - --format stream-json` ----
HERMES = agent_cli.CLI("hermes", "Hermes Agent (your setup)", "hermes",
                       "Get Hermes Agent from https://hermes-agent.nousresearch.com", "Run `hermes setup` once to pick a model provider.",
                       (("default", "Hermes default"),))


def _hermes_command(exe: str, model: str, mode: str, sid: str | None) -> list[str]:
    cmd = [exe, "chat", "--oneshot", "--query-file", "-", "--format", "stream-json"]
    if model and model != "default" and agent_cli._SAFE_OC.match(model):
        cmd += ["--model", model]
    if sid and agent_cli._SAFE.match(sid):
        cmd += ["--resume", sid]
    return cmd


def parse_hermes(ev: dict) -> tuple[list[dict], str | None]:
    """Hermes stream-json: system, text, tool_use, tool_result, result. Read loosely: unknown fields are skipped."""
    t, out = ev.get("type"), []
    sid = ev.get("session_id") or ev.get("sessionId")
    if t == "system":
        return [{"type": "status", "status": "thinking", "message": "Hermes started"}], sid
    if t == "text" and (ev.get("text") or ev.get("content")):
        out.append({"type": "assistant_delta", "delta": str(ev.get("text") or ev.get("content"))})
    elif t == "tool_use":
        out.append({"type": "tool_start", "tool": str(ev.get("name") or ev.get("tool") or "tool"), "id": ev.get("id") or ev.get("tool_use_id"),
                    "args": ev.get("input") or ev.get("args") or {}})
    elif t == "tool_result":
        bad = bool(ev.get("is_error")) or ev.get("ok") is False
        txt = agent_cli._text_of(ev.get("content") if ev.get("content") is not None else ev.get("output"))[:20000]
        out.append({"type": "tool_result", "id": ev.get("tool_use_id") or ev.get("id"), "ok": not bad,
                    "output": None if bad else txt, "error": txt if bad else None})
    elif t == "result":
        if ev.get("exit_code") not in (0, None) or ev.get("is_error"):
            out.append({"type": "error", "message": f"Hermes stopped: {str(ev.get('error') or ev.get('result') or ev.get('exit_code'))[:600]}"})
        else:
            out.append({"type": "final", "content": str(ev.get("result") or ev.get("text") or "") or None, "usage": ev.get("usage")})
    return out, sid


# ---- your own agents: any program that reads the prompt on stdin and prints its answer ----
_NAME = re.compile(r"^[\w .\-]{1,40}$")


def _path() -> Path:
    return home() / "agents.json"


def custom() -> list[dict[str, Any]]:
    try:
        data = json.loads(_path().read_text(encoding="utf-8"))
        return [a for a in data if isinstance(a, dict) and a.get("id")] if isinstance(data, list) else []
    except (OSError, ValueError):
        return []


def _custom_command(a: dict[str, Any]):
    def build(exe: str, model: str, mode: str, sid: str | None) -> list[str]:
        m = model if model and model != "default" and agent_cli._SAFE_OC.match(model) else ""
        args = [str(x) for x in a.get("args") or []]
        if any("{model}" in x for x in args):
            args = [x.replace("{model}", m) for x in args if m or x.strip() != "{model}"]
        return [exe, *args]
    return build


def _register_one(a: dict[str, Any]) -> None:
    models = tuple((str(m), str(m)) for m in a.get("models") or []) or (("default", f"{a['label']} default"),)
    cli = agent_cli.CLI(a["id"], a["label"], a["command"], "A program you added in Mtrini Bots.", "", models)
    agent_cli.CLIS[a["id"]] = cli
    agent_cli.PLAIN.add(a["id"])
    agent_cli.EXTRA_COMMANDS[a["id"]] = _custom_command(a)
    agent_cli.PARSERS[a["id"]] = lambda ev: ([], None)


def register() -> None:
    """Make Hermes and your own agents available to bots in this app."""
    # Claude Code takes full model ids too; list them, not just its short names (this app only).
    cc = agent_cli.CLIS["claude-code"]
    full = (("claude-opus-5-5", "Claude Opus 5.5"), ("claude-sonnet-5-5", "Claude Sonnet 5.5"), ("claude-haiku-5-5", "Claude Haiku 5.5"),
            ("claude-fable-5-2", "Claude Fable 5.2"))
    if not any(m[0] == full[0][0] for m in cc.models):
        agent_cli.CLIS["claude-code"] = agent_cli.CLI(cc.id, cc.label, cc.exe, cc.install, cc.login, (cc.models[0], *full, *cc.models[1:]))
    agent_cli.CLIS["hermes"] = HERMES
    agent_cli.EXTRA_COMMANDS["hermes"] = _hermes_command
    agent_cli.PARSERS["hermes"] = parse_hermes
    for k in [k for k in agent_cli.CLIS if k.startswith("agent-")]:
        agent_cli.CLIS.pop(k, None)
    for a in custom():
        _register_one(a)


def add(body: dict[str, Any]) -> dict[str, Any]:
    label = str(body.get("label") or "").strip()
    command = str(body.get("command") or "").strip()
    if not _NAME.match(label):
        raise BotError("Give it a short name: letters, numbers, spaces.")
    if not command:
        raise BotError("Which program runs it? For example: aider, goose, or a full path.")
    if not (shutil.which(command) or Path(command).is_file()):
        raise BotError(f"{command} is not on this computer. Install it first, or give the full path.")
    args = body.get("args") or []
    if isinstance(args, str):
        args = args.split()
    models = [m.strip() for m in (body.get("models") or []) if isinstance(m, str) and m.strip()]
    aid = "agent-" + re.sub(r"[^a-z0-9]+", "-", label.lower()).strip("-")
    items = custom()
    if any(a["id"] == aid for a in items) or aid.removeprefix("agent-") in agent_cli.CLIS:
        raise BotError(f'There is already an agent called "{label}".')
    a = {"id": aid, "label": label, "command": command, "args": [str(x) for x in args][:40], "models": models[:30]}
    _path().write_text(json.dumps([*items, a], indent=2), encoding="utf-8")
    register()
    return a


def remove(aid: str) -> None:
    _path().write_text(json.dumps([a for a in custom() if a["id"] != aid], indent=2), encoding="utf-8")
    agent_cli.CLIS.pop(aid, None)
    register()


# Brand of each built-in agent, for its logo in the app.
LOGO = {"claude-code": "claude", "codex-cli": "openai", "gemini-cli": "googlegemini", "opencode": "opencode", "hermes": ""}


def listing() -> dict[str, Any]:
    out = []
    for m in agent_cli.meta():
        if m["id"] == "hermes" and not m["installed"]:
            m = {**m, "hint": "Not installed. Get it from hermes-agent.nousresearch.com, then run hermes setup once to pick a model."}
        out.append({**m, "logo": LOGO.get(m["id"], ""), "custom": m["id"].startswith("agent-"),
                    "command": next((a["command"] for a in custom() if a["id"] == m["id"]), "")})
    return {"agents": out, "claude": bool(agent_cli.find("claude-code"))}


# ---- Mtrini Bots as an MCP server, for Claude Code and other MCP clients ----
PROTOCOL = "2025-06-18"
TOOLS = [
    {"name": "list_bots", "description": "List the user's Mtrini Bots: id, name, role and what each is doing.",
     "inputSchema": {"type": "object", "properties": {}}},
    {"name": "ask_bot", "description": "Send a message to one of the user's Mtrini Bots and wait for its reply. The bot works in its own "
     "folder with its own memory, tools and connectors, and asks the user in the Mtrini Bots app before any action that matters.",
     "inputSchema": {"type": "object", "required": ["bot", "message"], "properties": {
         "bot": {"type": "string", "description": "The bot's name or id"}, "message": {"type": "string"}}}},
]
ASK_TIMEOUT = 15 * 60
CREW_WAIT = 570  # under the crew connector's own 10-minute limit, so the asking bot hears "still working"


def _find_bot(key: str):
    from . import list_bots
    key = key.strip().lower()
    for b in list_bots():
        if b.id == key or b.name.lower() == key:
            return b
    raise BotError(f"No bot called {key}. Use list_bots to see them.")


CREW_TOOLS = [
    {"name": "list_bots", "description": "List the user's other bots: id, name, role and what each is doing. Ask one with "
     "ask_bot when its role fits the job better than yours.",
     "inputSchema": {"type": "object", "properties": {}}},
    {"name": "ask_bot", "description": "Hand a question or a task to another of the user's bots and wait for its answer (up "
     "to 10 minutes). It works in its own folder with its own memory and tools. Say everything it needs in the message; "
     "it cannot see your conversation. Use its answer in your own reply.",
     "inputSchema": {"type": "object", "required": ["bot", "message"], "properties": {
         "bot": {"type": "string", "description": "The bot's name or id"}, "message": {"type": "string"}}}},
]


async def _call(name: str, args: dict[str, Any], caller: str = "") -> str:
    from . import conversation, get, list_bots, runner
    asker = None
    if caller:
        try:
            asker = get(caller)
        except BotError:
            raise BotError("Unknown bot.") from None
    if name == "list_bots":
        return json.dumps([{"id": b.id, "name": b.name, "role": b.role, "doing": runner.state(b.id).get("label") or runner.state(b.id)["status"]}
                           for b in list_bots() if b.id != caller and not (asker and b.paused)], ensure_ascii=False)
    if name == "ask_bot":
        b = _find_bot(str(args.get("bot") or ""))
        text = str(args.get("message") or "").strip()
        if not text:
            raise BotError("Write a message for the bot.")
        if asker and b.id == asker.id:
            raise BotError("That is you. Ask another bot.")
        if b.paused:
            raise BotError(f"{b.name} is paused in Mtrini Bots.")
        if runner.busy(b.id):
            raise BotError(f"{b.name} is busy. Try again in a moment.")
        before = {m["id"] for m in conversation(b.id)}
        if asker:  # one bot asking another: the answer goes back to the asker, inside the asker's turn
            task = runner.start_turn(b.id, text[:20000], "crew", shown=text[:20000], asker=asker.name, nested=True)
        else:
            task = runner.start_turn(b.id, text[:20000], "mcp")
        try:
            await asyncio.wait_for(asyncio.shield(task), timeout=CREW_WAIT if asker else ASK_TIMEOUT)
        except asyncio.TimeoutError:
            return f"{b.name} is still working. Its answer will be in the Mtrini Bots app."
        new = [m for m in conversation(b.id) if m["id"] not in before and m["role"] == "assistant"]
        if not new:
            return f"{b.name} did not answer."
        last = new[-1]
        if last.get("approval"):
            return f"{b.name} is waiting for the user's approval in Mtrini Bots: {last['content']}"
        return str(last.get("content") or "")
    raise BotError(f"Unknown tool {name}.")


async def mcp_rpc(msg: dict[str, Any], caller: str = "") -> dict[str, Any] | None:
    """One JSON-RPC message from an MCP client (streamable HTTP, plain JSON responses). caller: the bot asking, if
    one of the user's bots is the client (see crew.py)."""
    mid, method = msg.get("id"), msg.get("method")
    if mid is None:
        return None  # a notification
    ok = lambda result: {"jsonrpc": "2.0", "id": mid, "result": result}  # noqa: E731
    if method == "initialize":
        return ok({"protocolVersion": PROTOCOL, "capabilities": {"tools": {}},
                   "serverInfo": {"name": "mtrini-bots", "version": "1"},
                   "instructions": "Your Mtrini Bots. Use list_bots, then ask_bot to give one a job."})
    if method == "ping":
        return ok({})
    if method == "tools/list":
        return ok({"tools": CREW_TOOLS if caller else TOOLS})
    if method == "tools/call":
        p = msg.get("params") or {}
        try:
            text = await _call(str(p.get("name")), p.get("arguments") or {}, caller)
            return ok({"content": [{"type": "text", "text": text}]})
        except BotError as e:
            return ok({"content": [{"type": "text", "text": str(e)}], "isError": True})
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"Unknown method {method}"}}


def link_claude(url: str) -> dict[str, Any]:
    """Add Mtrini Bots to Claude Code (user scope), the same as running `claude mcp add` yourself."""
    exe = agent_cli.find("claude-code")
    if not exe:
        raise BotError("Claude Code is not installed on this computer.")
    from ..proc import NO_WINDOW
    base = [exe, "mcp"]
    try:
        subprocess.run([*base, "remove", "--scope", "user", "mtrini-bots"], capture_output=True, text=True, timeout=30,
                       stdin=subprocess.DEVNULL, **NO_WINDOW)
        r = subprocess.run([*base, "add", "--transport", "http", "--scope", "user", "mtrini-bots", url], capture_output=True,
                           text=True, timeout=30, stdin=subprocess.DEVNULL, **NO_WINDOW)
    except (OSError, subprocess.SubprocessError) as e:
        raise BotError(f"Could not run Claude Code: {e}") from None
    if r.returncode != 0:
        raise BotError(f"Claude Code said: {(r.stderr or r.stdout).strip()[:300]}")
    return {"ok": True}
