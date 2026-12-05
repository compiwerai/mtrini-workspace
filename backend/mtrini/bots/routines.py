"""Routines: work a bot does on a schedule (every N minutes, every day, or on chosen weekdays), or when a
file lands in a folder you pick.

Times are the computer's local time. A routine that was due while the app was closed runs once when
the app starts, then goes back to its schedule. A folder routine notices files that arrived while the app was
closed the next time it looks.
"""
from __future__ import annotations

import datetime as dt
import fnmatch
import re
import shutil
import time
import uuid
from pathlib import Path
from typing import Any

from . import _LOCK, BotError, _read, _write, bot_dir, files_dir, home, list_bots

DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
_TIME = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")
MIN_INTERVAL = 5  # minutes
KINDS = ("interval", "daily", "weekly", "folder")
FOLDER_EVERY = 30  # seconds between looks in a watched folder
SETTLE = 5  # a file must sit still this long, so a download is finished before the bot sees it
MAX_COPY = 100 * 1024 * 1024  # bigger files are named to the bot, not copied
MAX_FILES = 20  # per run
PARTIAL = ("*.crdownload", "*.part", "*.partial", "*.tmp", "*.download", "~$*", ".~lock*", "desktop.ini", "thumbs.db")


def _path(bid: str):
    return bot_dir(bid) / "routines.json"


def load(bid: str) -> list[dict[str, Any]]:
    data = _read(_path(bid), [])
    return data if isinstance(data, list) else []


def _hm(value: str) -> tuple[int, int]:
    m = _TIME.match(str(value or "").strip())
    if not m:
        raise BotError("Give the time as HH:MM, for example 08:30.")
    return int(m.group(1)), int(m.group(2))


def next_run(r: dict[str, Any], after: float) -> float:
    """The first time this routine is due strictly after `after`."""
    kind = r.get("kind")
    if kind == "interval":
        return after + max(MIN_INTERVAL, int(r.get("minutes") or 60)) * 60
    if kind == "folder":
        return after + FOLDER_EVERY
    h, m = _hm(r.get("time", "09:00"))
    base = dt.datetime.fromtimestamp(after)
    days = sorted(set(int(d) for d in (r.get("days") or []) if 0 <= int(d) <= 6)) if kind == "weekly" else list(range(7))
    if not days:
        days = list(range(7))
    for add in range(0, 8):
        day = (base + dt.timedelta(days=add)).replace(hour=h, minute=m, second=0, microsecond=0)
        if day.weekday() in days and day.timestamp() > after:
            return day.timestamp()
    return after + 86400


def describe(r: dict[str, Any]) -> str:
    kind = r.get("kind")
    if kind == "folder":
        name = Path(str(r.get("folder") or "")).name or str(r.get("folder") or "a folder")
        what = f"a {r['pattern']} file" if r.get("pattern") else "a file"
        return f"When {what} lands in {name}"
    if kind == "interval":
        n = max(MIN_INTERVAL, int(r.get("minutes") or 60))
        if n % 60 == 0:
            return "Every hour" if n == 60 else f"Every {n // 60} hours"
        return f"Every {n} minutes"
    t = r.get("time", "09:00")
    if kind == "weekly":
        days = sorted(set(int(d) for d in (r.get("days") or [])))
        if days and len(days) < 7:
            return f"{', '.join(DAYS[d] for d in days)} at {t}"
    return f"Every day at {t}"


def _clean(data: dict[str, Any], old: dict[str, Any] | None = None) -> dict[str, Any]:
    title = " ".join(str(data.get("title", "")).split())[:80]
    prompt = str(data.get("prompt", "")).strip()[:4000]
    if not title:
        raise BotError("Give the routine a name.")
    if len(prompt) < 3:
        raise BotError("Say what the bot should do.")
    kind = data.get("kind") if data.get("kind") in KINDS else "daily"
    r: dict[str, Any] = {"id": (old or {}).get("id") or uuid.uuid4().hex[:8], "title": title, "prompt": prompt,
                         "kind": kind, "enabled": bool(data.get("enabled", True)),
                         "lastRun": (old or {}).get("lastRun"), "lastResult": (old or {}).get("lastResult", "")}
    if kind == "folder":
        folder = Path(str(data.get("folder") or "").strip().strip('"')).expanduser()
        if not str(data.get("folder") or "").strip() or not folder.is_absolute() or not folder.is_dir():
            raise BotError("Pick a folder that exists on this computer.")
        bots_home = home().resolve()
        if folder.resolve() == bots_home or bots_home in folder.resolve().parents:
            raise BotError("Pick a folder outside the bots' own folders.")  # the copies would set it off again
        r["folder"] = str(folder)
        r["pattern"] = " ".join(str(data.get("pattern") or "").split())[:40]
        # Switching it back on starts afresh too: what landed while it was off is not news.
        same = old and old.get("kind") == "folder" and old.get("folder") == r["folder"] and old.get("enabled") == r["enabled"]
        r["since"] = float(old["since"]) if same and old.get("since") else time.time()  # only files that arrive from now on
    elif kind == "interval":
        try:
            r["minutes"] = max(MIN_INTERVAL, int(data.get("minutes") or 60))
        except (TypeError, ValueError):
            raise BotError("Give the interval as a number of minutes.") from None
    else:
        h, m = _hm(data.get("time", "09:00"))
        r["time"] = f"{h:02d}:{m:02d}"
        if kind == "weekly":
            try:
                r["days"] = sorted(set(int(d) for d in (data.get("days") or []) if 0 <= int(d) <= 6))
            except (TypeError, ValueError):
                raise BotError("Days must be numbers from 0 (Monday) to 6 (Sunday).") from None
            if not r["days"]:
                raise BotError("Pick at least one day.")
    r["nextRun"] = next_run(r, time.time())
    r["when"] = describe(r)
    return r


def upsert(bid: str, data: dict[str, Any]) -> dict[str, Any]:
    with _LOCK:
        items = load(bid)
        old = next((x for x in items if x.get("id") == data.get("id")), None)
        r = _clean(data, old)
        if old:
            items[items.index(old)] = r
        else:
            if len(items) >= 20:
                raise BotError("A bot can have 20 routines at most.")
            items.append(r)
        _write(_path(bid), items)
        return r


def remove(bid: str, rid: str) -> bool:
    with _LOCK:
        items = load(bid)
        keep = [x for x in items if x.get("id") != rid]
        _write(_path(bid), keep)
        return len(keep) != len(items)


def get(bid: str, rid: str) -> dict[str, Any]:
    for r in load(bid):
        if r.get("id") == rid:
            return r
    raise BotError("That routine is gone.")


def mark_run(bid: str, rid: str, result: str = "", when: float | None = None) -> None:
    with _LOCK:
        items = load(bid)
        for r in items:
            if r.get("id") == rid:
                now = when or time.time()
                r["lastRun"] = now
                if result:
                    r["lastResult"] = result[:200]
                r["nextRun"] = next_run(r, now)
        _write(_path(bid), items)


def due(now: float | None = None) -> list[tuple[str, dict[str, Any]]]:
    """Routines whose time has come, each rescheduled so it is returned once."""
    now = now or time.time()
    out: list[tuple[str, dict[str, Any]]] = []
    with _LOCK:
        for bot in list_bots():
            if bot.paused:
                continue
            items = load(bot.id)
            changed = False
            for r in items:
                if r.get("enabled") and float(r.get("nextRun") or 0) <= now:
                    r["nextRun"] = next_run(r, now)
                    changed = True
                    if r.get("kind") == "folder":
                        found, newest = arrivals(r, now)
                        if not found:
                            continue  # nothing new: look again in FOLDER_EVERY seconds
                        r["since"] = newest
                        r["lastRun"] = now
                        out.append((bot.id, {**r, "arrived": take(bot.id, found)}))
                        continue
                    r["lastRun"] = now
                    out.append((bot.id, dict(r)))
            if changed:
                _write(_path(bot.id), items)
    return out


def arrivals(r: dict[str, Any], now: float) -> tuple[list[Path], float]:
    """Files that landed in a folder routine's folder since it last looked (and have finished arriving)."""
    folder, since = Path(str(r.get("folder") or "")), float(r.get("since") or now)
    pattern = str(r.get("pattern") or "").lower()
    found: list[tuple[float, Path]] = []
    try:
        entries = list(folder.iterdir())
    except OSError:
        return [], since  # the folder is gone or unplugged: try again later
    for p in entries:
        name = p.name.lower()
        if any(fnmatch.fnmatch(name, x) for x in PARTIAL) or (pattern and not fnmatch.fnmatch(name, pattern)):
            continue
        try:
            st = p.stat()
        except OSError:
            continue
        if not p.is_file() or st.st_mtime <= since and getattr(st, "st_ctime", 0) <= since:
            continue
        if now - st.st_mtime < SETTLE:
            return [], since  # something is still being written: wait for it, so one download is one run
        found.append((max(st.st_mtime, getattr(st, "st_ctime", 0)), p))
    found.sort()
    found = found[:MAX_FILES]
    return [p for _, p in found], (found[-1][0] if found else since)


def take(bid: str, files: list[Path]) -> list[dict[str, Any]]:
    """Copy the new files into the bot's folder (incoming/), where its tools can read them."""
    dest = files_dir(bid) / "incoming"
    dest.mkdir(parents=True, exist_ok=True)
    out = []
    for p in files:
        item: dict[str, Any] = {"name": p.name, "from": str(p)}
        try:
            size = p.stat().st_size
            item["size"] = size
            if size <= MAX_COPY:
                target = dest / p.name
                n = 1
                while target.exists():
                    n += 1
                    target = dest / f"{p.stem} ({n}){p.suffix}"
                shutil.copy2(p, target)
                item["path"] = f"incoming/{target.name}"
        except OSError:
            pass
        out.append(item)
    return out


def arrived_note(r: dict[str, Any]) -> str:
    """What the bot is told about the files that set the routine off."""
    lines = []
    for f in r.get("arrived") or []:
        where = f"copied to your folder as {f['path']}" if f.get("path") else "too big to copy; it stays where it is"
        lines.append(f"- {f['name']} ({where})")
    return f"New files arrived in {r.get('folder')}:\n" + "\n".join(lines)
