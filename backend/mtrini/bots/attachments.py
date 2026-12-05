"""Files you attach to a message: saved in the bot's folder (attachments/<date>/), so its tools can read them.

Images also go to the model with the message, for models that see. A PDF gets a text copy next to it
(name.pdf.txt), because the bot's tools read text.
"""
from __future__ import annotations

import base64
import binascii
import datetime as dt
import re
from pathlib import Path
from typing import Any

from . import BotError, files_dir

MAX_FILES = 8
MAX_BYTES = 25 * 1024 * 1024  # per file
MAX_IMAGE = 5 * 1024 * 1024  # sent to the model; bigger images are only saved
IMAGE_TYPES = ("image/png", "image/jpeg", "image/webp", "image/gif")
_UNSAFE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def _safe(name: str) -> str:
    name = _UNSAFE.sub("_", Path(str(name or "file")).name).strip(" .") or "file"
    return name[-120:]


def save(bid: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Decode [{name, mime, data(base64)}] into the bot's folder. Returns [{name, path, mime, size}]."""
    if len(items) > MAX_FILES:
        raise BotError(f"Attach up to {MAX_FILES} files at a time.")
    day = dt.date.today().isoformat()
    dest = files_dir(bid) / "attachments" / day
    out: list[dict[str, Any]] = []
    for it in items:
        name = _safe(it.get("name", ""))
        try:
            raw = base64.b64decode(str(it.get("data") or ""), validate=False)
        except (binascii.Error, ValueError):
            raise BotError(f"{name} could not be read.") from None
        if len(raw) > MAX_BYTES:
            raise BotError(f"{name} is over {MAX_BYTES // (1024 * 1024)} MB.")
        dest.mkdir(parents=True, exist_ok=True)
        target, n = dest / name, 1
        while target.exists():
            n += 1
            stem, dot, ext = name.rpartition(".")
            target = dest / (f"{stem} ({n}).{ext}" if dot and stem else f"{name} ({n})")
        target.write_bytes(raw)
        mime = str(it.get("mime") or "application/octet-stream")[:100]
        f = {"name": name, "path": target.relative_to(files_dir(bid)).as_posix(), "mime": mime, "size": len(raw)}
        if mime == "application/pdf" or name.lower().endswith(".pdf"):
            text = pdf_text(target)
            if text:
                (target.parent / (target.name + ".txt")).write_text(text, encoding="utf-8")
                f["text"] = f["path"] + ".txt"
        out.append(f)
    return out


def pdf_text(p: Path, limit: int = 400_000) -> str:
    try:
        from pypdf import PdfReader
    except ImportError:
        return ""
    try:
        parts, size = [], 0
        for page in PdfReader(str(p)).pages:
            t = page.extract_text() or ""
            parts.append(t)
            size += len(t)
            if size > limit:
                break
        return "\n\n".join(parts).strip()[:limit]
    except Exception:  # noqa: BLE001  (a broken or locked PDF is just not readable)
        return ""


def _kb(n: int) -> str:
    return f"{n / (1024 * 1024):.1f} MB" if n >= 1024 * 1024 else f"{max(1, n // 1024)} KB"


def note(files: list[dict[str, Any]]) -> str:
    """What the bot is told about the files attached to the message."""
    lines = []
    for f in files:
        how = ""
        if f.get("text"):
            how = f"; its text is in {f['text']}"
        elif str(f.get("mime", "")).startswith("image/"):
            how = "; you can see it with this message if your model takes images"
        elif f["name"].lower().endswith(".pdf"):
            how = "; no text could be taken out of it (it may be scanned)"
        lines.append(f"- {f['path']} ({_kb(int(f.get('size') or 0))}{how})")
    return "\n\nThe user attached these files, saved in your folder:\n" + "\n".join(lines)


def images(bid: str, files: list[dict[str, Any]]) -> list[dict[str, str]]:
    """The attached images, for the model to see."""
    out = []
    root = files_dir(bid)
    for f in files:
        if f.get("mime") in IMAGE_TYPES and int(f.get("size") or 0) <= MAX_IMAGE:
            try:
                out.append({"mime": f["mime"], "data": base64.b64encode((root / f["path"]).read_bytes()).decode()})
            except OSError:
                continue
    return out[:MAX_FILES]
