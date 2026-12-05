"""Bots work together: each bot can ask the user's other bots for help.

It is the same MCP server that Claude Code uses ("Add to Claude Code"), offered to every bot as a connector
named "crew". The app vouches for it, so asking needs no approval card: the bot that is asked still stops for
the user's yes before anything that acts outside its folder. Each bot's token says who is asking, so a bot
never sees or asks itself. Switch it off per bot with its "Can ask other bots" setting.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from .. import mcp
from . import BotError, files_dir, get, home, list_bots

NAME = "crew"
TIMEOUT = 600  # seconds a bot waits for another's answer
_BASE = {"url": "http://127.0.0.1:8789"}  # where this app listens; set from the first request it gets


def remember(url: str) -> None:
    """The app's own address (scheme, host and port), seen on a request from this computer."""
    if url.startswith(("http://127.0.0.1:", "http://localhost:")):
        _BASE["url"] = url.rstrip("/")


def token(bid: str) -> str:
    return f"crew:{bid}"


def caller(authorization: str) -> str:
    """The bot behind a request, from its token; empty for Claude Code and other clients."""
    tok = str(authorization or "").removeprefix("Bearer ").strip()
    return tok.removeprefix("crew:") if tok.startswith("crew:") else ""


def for_root(root: Path) -> list[dict[str, Any]]:
    """MCP source hook: in a bot's folder, offer the crew server (when the bot may ask and has someone to ask)."""
    try:
        root = Path(root).resolve()
        if root.name != "files" or root.parent.parent != home().resolve():
            return []
        bid = root.parent.name
        if files_dir(bid).resolve() != root or not get(bid).crew:
            return []
        if not any(b.id != bid and not b.paused for b in list_bots()):
            return []
    except (OSError, BotError):
        return []
    return [{"name": NAME, "transport": "http", "url": _BASE["url"] + "/api/bots/mcp", "token": token(bid),
             "enabled": True, "trusted": True, "timeout": TIMEOUT}]


def register() -> None:
    if for_root not in mcp.SOURCES:
        mcp.SOURCES.append(for_root)
