"""A bot's terminal: every command it ran, with what came out, and commands the user runs in its folder.

The log lives next to the bot's folder, not in it, so the bot cannot rewrite what it ran.
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import time
import uuid
from pathlib import Path
from typing import Any

from ..proc import NO_WINDOW
from . import BotError, bot_dir, files_dir

KEEP = 300  # entries kept per bot
MAX_OUTPUT = 20_000  # characters of output kept per command
TIMEOUT = 600.0  # a command of yours runs at most this long

_RUNNING: dict[str, tuple[asyncio.subprocess.Process, str]] = {}  # bot id -> (process, entry id)


def _path(bid: str) -> Path:
    return bot_dir(bid) / "terminal.jsonl"


def history(bid: str, limit: int = 120) -> list[dict[str, Any]]:
    p = _path(bid)
    if not p.exists():
        return []
    out = []
    for line in p.read_text(encoding="utf-8", errors="replace").splitlines()[-limit:]:
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out


def record(bid: str, entry: dict[str, Any]) -> dict[str, Any]:
    e = {"id": entry.get("id") or uuid.uuid4().hex[:10], "who": entry.get("who", "bot"),
         "command": str(entry.get("command") or "")[:4000], "output": str(entry.get("output") or "")[-MAX_OUTPUT:],
         "exit": entry.get("exit"), "at": entry.get("at") or time.time()}
    if entry.get("asked"):
        e["asked"] = True
    p = _path(bid)
    p.parent.mkdir(parents=True, exist_ok=True)
    lines = p.read_text(encoding="utf-8", errors="replace").splitlines() if p.exists() else []
    lines = (lines + [json.dumps(e, ensure_ascii=False)])[-KEEP:]
    p.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return e


def clear(bid: str) -> None:
    try:
        _path(bid).unlink()
    except OSError:
        pass


def output_text(out: Any, error: str | None = None) -> tuple[str, int | None]:
    """What a bot's execute_command gave back, as terminal text and an exit code."""
    if isinstance(out, dict):
        text = str(out.get("stdout") or "")
        if out.get("stderr"):
            text = (text + ("\n" if text and not text.endswith("\n") else "") + str(out["stderr"]))
        code = out.get("exitCode")
        return text, int(code) if isinstance(code, int) else None
    if out is not None:
        return str(out), None
    return str(error or ""), None


def running(bid: str) -> str:
    """The entry id of the command of yours still running for this bot, or ''."""
    r = _RUNNING.get(bid)
    return r[1] if r and r[0].returncode is None else ""


async def run(bid: str, command: str, publish) -> dict[str, Any]:
    """Run a command of the user's in the bot's folder, streaming what it prints. One at a time per bot."""
    cmd = command.strip()
    if not cmd:
        raise BotError("Type a command first.")
    if running(bid):
        raise BotError("A command is still running here. Stop it first.")
    root = files_dir(bid)
    eid = uuid.uuid4().hex[:10]
    started = time.time()
    if os.name == "nt":
        proc = await asyncio.create_subprocess_shell(cmd, cwd=str(root), stdin=asyncio.subprocess.DEVNULL,
                                                     stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                                                     **NO_WINDOW)
    else:
        proc = await asyncio.create_subprocess_shell(cmd, cwd=str(root), executable="/bin/sh",
                                                     stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
                                                     stderr=asyncio.subprocess.STDOUT, start_new_session=True)
    _RUNNING[bid] = (proc, eid)
    publish({"type": "terminal", "bot": bid, "entry": {"id": eid, "who": "you", "command": cmd, "output": "",
                                                       "exit": None, "at": started, "running": True}})
    chunks: list[str] = []

    async def pump() -> None:
        assert proc.stdout is not None
        while True:
            data = await proc.stdout.read(4096)
            if not data:
                break
            text = data.decode("utf-8", errors="replace")
            chunks.append(text)
            publish({"type": "terminal", "bot": bid, "id": eid, "chunk": text[-MAX_OUTPUT:]})

    try:
        await asyncio.wait_for(pump(), TIMEOUT)
        code = await proc.wait()
    except asyncio.TimeoutError:
        await _kill(proc)
        chunks.append(f"\n(stopped after {int(TIMEOUT // 60)} minutes)")
        code = 124
    finally:
        _RUNNING.pop(bid, None)
    entry = record(bid, {"id": eid, "who": "you", "command": cmd, "output": "".join(chunks), "exit": code,
                         "at": started})
    publish({"type": "terminal", "bot": bid, "entry": entry})
    return entry


async def stop(bid: str) -> bool:
    r = _RUNNING.get(bid)
    if not r or r[0].returncode is not None:
        return False
    await _kill(r[0])
    return True


async def _kill(proc: asyncio.subprocess.Process) -> None:
    """Stop a command and whatever it started (cmd.exe's children outlive it otherwise)."""
    if proc.returncode is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True, timeout=10,
                           **NO_WINDOW)  # noqa: S603,S607
        else:
            import signal
            os.killpg(proc.pid, signal.SIGTERM)
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        proc.kill()
    except ProcessLookupError:
        pass


# ---- how freely a bot runs commands (Bot.commands) ----
# "folder" lets a command run without asking when it looks like it stays in the bot's folder and does not delete
# or change the computer. It is a check on the words of the command, not a sandbox: the app says so.
_TOUCHES_COMPUTER = re.compile(
    r"(^|[\s;&|(`])(rm|del|erase|rd|rmdir|remove-item|ri|unlink|shred|truncate|format|mkfs|diskpart|"
    r"sudo|su|runas|doas|chmod|chown|icacls|takeown|attrib|reg|regedit|setx|schtasks|crontab|sc|net|netsh|"
    r"shutdown|restart-computer|stop-computer|taskkill|kill|killall|pkill|stop-process|"
    r"winget|choco|scoop|apt|apt-get|dnf|yum|pacman|brew|snap|flatpak|"
    r"set-executionpolicy|new-service|set-service|start-process|invoke-expression|iex)(?=$|[\s;&|)`.])", re.I)
_INSTALLS = re.compile(
    r"\b(pip3?|gem|cargo|go|conda|uv\s+pip|python3?\s+-m\s+pip)\s+(install|uninstall)\b"  # into the computer's own
    r"|\b(npm|pnpm|yarn)\s+(install|i|add|uninstall|remove|rm)\b.*\s(-g|--global)\b"  # global packages
    r"|\bgit\s+(reset\s+--hard|clean|push)\b", re.I)
_OUTSIDE = re.compile(
    r"(^|[\s\"'=(\\/])\.\.([\\/]|$|[\s\"'])"  # ..
    r"|(^|[\s\"'=(])~"  # ~ (home)
    r"|%[A-Za-z_][A-Za-z0-9_()]*%"  # %USERPROFILE%
    r"|\$(env:|HOME\b|\{)"  # $env:..., $HOME, ${...}
    r"|(^|[\s\"'=(])[A-Za-z]:([\\/]|$|[\s\"'])"  # C:\ or D:
    r"|\\\\"  # \\server\share
    r"|(^|[\s\"'=(])/[^\s/]+/", re.I)  # /etc/... (a lone /b is a Windows switch)
_POSIX_ROOT = re.compile(r"(^|[\s\"'=(])/(?![A-Za-z0-9?]{1,2}(\s|$))")


def stays_in_folder(root: Path, command: str, cwd: str = "") -> bool:
    """True when a command looks like it only works inside the bot's folder and changes nothing else."""
    from ..security import classify_command

    cmd = command.strip()
    if not cmd or classify_command(cmd) == "destructive":
        return False
    if _TOUCHES_COMPUTER.search(cmd) or _INSTALLS.search(cmd) or _OUTSIDE.search(cmd):
        return False
    if os.name != "nt" and _POSIX_ROOT.search(cmd):
        return False
    if cwd:
        try:
            p = Path(cwd) if Path(cwd).is_absolute() else root / cwd
            p.resolve().relative_to(root.resolve())
        except (ValueError, OSError):
            return False
    return True


def _bot_for(root: Path):
    from . import get, home

    try:
        r = root.resolve()
        if r.name != "files" or r.parent.parent != home().resolve():
            return None
        return get(r.parent.name)
    except (BotError, OSError):
        return None


def policy(root: Path, tool: str, args: dict[str, Any]) -> bool | None:
    if tool != "execute_command":
        return None
    bot = _bot_for(root)
    if bot is None or bot.commands == "ask":
        return None
    if bot.commands == "all":
        return True
    if bot.commands == "folder":
        return stays_in_folder(root, str(args.get("command") or ""), str(args.get("cwd") or ""))
    return None


def register() -> None:
    from ..agent import permissions

    if policy not in permissions.POLICIES:
        permissions.POLICIES.append(policy)
