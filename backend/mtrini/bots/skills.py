"""Skills: written instructions a bot follows for one kind of job (a SKILL.md, the same format Claude Code uses).

Add one from the starter set, from community skills on GitHub, from any GitHub link, or write your own. Each is on
for all bots or chosen ones. Before a turn, the bot's skills are copied into its folder (.mtrini/skills/<name>) so
any model or agent can read them; the bot sees the list and reads a skill when it fits, or you call one with /name.
Only SKILL.md text is ever fetched: scripts and other files in a skill folder are never downloaded or run.
"""
from __future__ import annotations

import json
import re
import shutil
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

from .. import __version__
from ..project import library, parse_skill, valid_skill_name
from ..project import skill_import as gh
from . import BotError, files_dir, home, list_bots

# Starter skills for bots that work for you: research, reports, watching things. Coding skills follow them.
STARTERS: list[dict[str, str]] = [
    {"name": "research", "category": "Research", "description": "Answer a question from several good sources, with links",
     "content": """1. Search with two or three different phrasings; prefer primary sources (official sites, papers, docs).
2. Open the best results and read them. Do not answer from search snippets alone.
3. Answer in a few short paragraphs or bullets. Put a link after every fact you took from a page.
4. Say plainly what you could not confirm, and where sources disagree."""},
    {"name": "daily-brief", "category": "Research", "description": "A short brief of what is new on the topics the user follows",
     "content": """1. Read your notes for the topics and sources the user cares about. Ask once if there are none.
2. Find what is new since the last brief (check your notes for its date). Skip anything already reported.
3. Write at most 5 items: a bold one-line headline, one sentence on why it matters, and the link.
4. Save today's date and the headlines in your notes so tomorrow's brief does not repeat them."""},
    {"name": "watch-a-page", "category": "Watching", "description": "Check a page for a change (price, stock, a new post) and report only when it changes",
     "content": """1. Open the page and find the exact value to watch (a price, "in stock", the newest item).
2. Compare it with the last value in your notes. If nothing changed, reply in one line and stop.
3. If it changed, report old value, new value and the link, in two lines.
4. Save the new value and the time in your notes."""},
    {"name": "job-hunt", "category": "Watching", "description": "Find new job listings that match the user's role, place and level",
     "content": """1. Use the role, place, level and must-haves in your notes. Ask once if they are missing.
2. Search job boards and company career pages. Skip listings older than two weeks or already in your notes.
3. For each match: title, company, place, salary if listed, one line on why it fits, and the link.
4. Never apply or contact anyone. Save the links you reported."""},
    {"name": "summarize", "category": "Writing", "description": "Summarize a page, file or thread in a few lines",
     "content": """1. Read the whole thing first.
2. Give the point in one sentence, then 3 to 5 bullets with the key facts, numbers and decisions.
3. End with what the user may need to do, if anything. Keep names, dates and figures exact."""},
    {"name": "draft-a-post", "category": "Writing", "description": "Draft a post for X, LinkedIn or a newsletter in the user's voice",
     "content": """1. Read earlier posts or notes on the user's voice, if any.
2. Write one draft that fits the place: X under 280 characters, LinkedIn a few short paragraphs.
3. Plain words, one idea, no hashtags unless asked, no made-up numbers.
4. Only draft. Never post or send anything yourself."""},
    {"name": "meeting-notes", "category": "Writing", "description": "Turn rough notes or a transcript into decisions and next steps",
     "content": """1. List the decisions made, one line each.
2. List the next steps as "who: what, by when". Mark missing owners or dates with "?".
3. Add open questions last. Keep it under a page."""},
    {"name": "compare-options", "category": "Research", "description": "Compare products, plans or tools side by side and recommend one",
     "content": """1. Agree on what matters (price, limits, features) from the user's message or notes.
2. Find current facts on each option from its own site. Note the date you checked.
3. Give a small table, then one recommendation and why, in two sentences.
4. Link every price and limit you quote."""},
]

# Community skills: public GitHub repositories of SKILL.md files. Browsing fetches their text only.
COMMUNITY = [
    {"repo": "anthropics/skills", "title": "Anthropic skills", "blurb": "The official examples: documents, design, writing, testing and more."},
    {"repo": "obra/superpowers", "title": "Superpowers", "blurb": "Skills for coding agents: planning, debugging, test-driven work."},
]
_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
CACHE_SECONDS = 3600

MAX_SKILL_CHARS = 60_000  # a bot reads a skill from its folder, so it can be longer than a prompt
IN_PROMPT = 16_000  # a skill called with /name goes into the prompt up to this much
MANAGED = ".from-mtrini-bots"  # the list of skills a bot's folder got from here (its own skills are left alone)


def _store() -> Path:
    return home() / "skills"


def _cfg_path() -> Path:
    return home() / "skills.json"


def _cfg() -> dict[str, dict[str, Any]]:
    try:
        data = json.loads(_cfg_path().read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_cfg(cfg: dict[str, dict[str, Any]]) -> None:
    _cfg_path().parent.mkdir(parents=True, exist_ok=True)
    _cfg_path().write_text(json.dumps(cfg, indent=2), encoding="utf-8")


def _read(name: str) -> tuple[dict[str, str], str] | None:
    p = _store() / name / "SKILL.md"
    if not valid_skill_name(name) or not p.exists():
        return None
    try:
        return parse_skill(p.read_text(encoding="utf-8"))
    except OSError:
        return None


def _write(name: str, description: str, body: str) -> None:
    if not valid_skill_name(name):
        raise BotError("Skill names use lowercase letters, numbers and dashes.")
    desc = " ".join((description or "").split())[:300]
    text = (body or "").strip()
    if not desc or not text:
        raise BotError("A skill needs a one-line description and instructions.")
    if len(text) > MAX_SKILL_CHARS:
        raise BotError(f"Skill instructions are limited to {MAX_SKILL_CHARS:,} characters.")
    folder = _store() / name
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "SKILL.md").write_text(f"---\nname: {name}\ndescription: {desc}\n---\n\n{text}\n", encoding="utf-8")


def _bots_value(v: Any) -> str | list[str]:
    if v in (None, "all"):
        return "all"
    if not isinstance(v, list):
        raise BotError("Pick which bots can use it.")
    ids = {b.id for b in list_bots()}
    return [str(x) for x in v if str(x) in ids]


def listing() -> dict[str, Any]:
    cfg = _cfg()
    out = []
    if _store().exists():
        for d in sorted(_store().iterdir()):
            got = _read(d.name) if d.is_dir() else None
            if got is None:
                continue
            meta, body = got
            c = cfg.get(d.name, {})
            out.append({"name": d.name, "description": meta.get("description", ""), "source": c.get("source", "yours"),
                        "bots": c.get("bots", "all"), "enabled": c.get("enabled", True), "chars": len(body)})
    have = {s["name"] for s in out}
    starters = [{**s, "content": None, "installed": s["name"] in have} for s in STARTERS]
    coding = [{"name": s["name"], "category": "For code", "description": s["description"], "installed": s["name"] in have}
              for s in library.library()]
    return {"skills": out, "starters": starters + coding, "community": COMMUNITY}


def read(name: str) -> dict[str, Any]:
    got = _read(name)
    if got is None:
        raise BotError("Unknown skill.")
    meta, body = got
    return {"name": name, "description": meta.get("description", ""), "body": body}


def add(body: dict[str, Any]) -> dict[str, Any]:
    """Add a starter (`starter`), or your own (`name`, `description`, `body`)."""
    name = str(body.get("starter") or "").strip()
    cfg = _cfg()
    if name:
        s = next((x for x in STARTERS if x["name"] == name), None) or library.get(name)
        if s is None:
            raise BotError("Unknown starter skill.")
        _write(s["name"], s["description"], s["content"])
        cfg[s["name"]] = {"source": "starter", "bots": _bots_value(body.get("bots")), "enabled": True}
    else:
        name = gh.slug(str(body.get("name") or ""))
        if not valid_skill_name(name):
            raise BotError("Give the skill a short name.")
        _write(name, str(body.get("description") or ""), str(body.get("body") or ""))
        prev = cfg.get(name, {})
        cfg[name] = {"source": prev.get("source", "yours"), "bots": _bots_value(body.get("bots", prev.get("bots"))), "enabled": True}
    _save_cfg(cfg)
    return listing()


def update(name: str, patch: dict[str, Any]) -> dict[str, Any]:
    if _read(name) is None:
        raise BotError("Unknown skill.")
    cfg = _cfg()
    c = cfg.setdefault(name, {"source": "yours", "bots": "all", "enabled": True})
    if "enabled" in patch:
        c["enabled"] = bool(patch["enabled"])
    if "bots" in patch:
        c["bots"] = _bots_value(patch["bots"])
    if patch.get("bot"):  # switch it on or off for one bot
        everyone = [b.id for b in list_bots()]
        have = everyone if c.get("bots", "all") == "all" else [x for x in c.get("bots") or [] if x in everyone]
        have = [x for x in have if x != patch["bot"]] + ([str(patch["bot"])] if patch.get("on") else [])
        c["bots"] = "all" if set(have) >= set(everyone) else [x for x in everyone if x in have]
    _save_cfg(cfg)
    return listing()


def remove(name: str) -> dict[str, Any]:
    if not valid_skill_name(name):
        raise BotError("Unknown skill.")
    folder = _store() / name
    if folder.exists():
        shutil.rmtree(folder)
    cfg = _cfg()
    cfg.pop(name, None)
    _save_cfg(cfg)
    return listing()


# ---- GitHub: community collections and any link ----
def _client() -> httpx.Client:
    headers = {"User-Agent": f"MtriniBots/{__version__}", "Accept": "application/vnd.github+json"}
    from .connectors import _gh_token  # signed in with the GitHub CLI: a higher rate limit, nothing else
    token = _gh_token()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return httpx.Client(timeout=20, follow_redirects=True, headers=headers)


def _wrap(e: Exception) -> BotError:
    if isinstance(e, ValueError):
        return BotError(str(e))
    return BotError("Couldn't reach GitHub. Check your connection and try again.")


def _description(text: str, meta: dict[str, str]) -> str:
    """The front matter's description, including YAML's folded (>) and literal (|) forms over several lines."""
    v = meta.get("description", "")
    if v in (">", "|", ">-", "|-", ">+", "|+") and text.startswith("---"):
        lines = text.splitlines()
        for i, line in enumerate(lines):
            if line.lower().startswith("description:"):
                more = []
                for nxt in lines[i + 1:]:
                    if nxt.startswith((" ", "	")) and nxt.strip():
                        more.append(nxt.strip())
                    else:
                        break
                v = " ".join(more)
                break
    return " ".join(v.split())[:300]


def find(url: str, make=None) -> dict[str, Any]:
    """The skills at a GitHub link (repo, folder or SKILL.md), with their text kept for install. Cached an hour."""
    hit = _CACHE.get(url)
    if hit and time.time() - hit[0] < CACHE_SECONDS:
        return hit[1]
    have = {s["name"] for s in listing()["skills"]}
    try:
        src = gh.parse_url(url)
        with (make or _client)() as c:
            ref, paths = gh._skill_paths(c, src)
            if not paths:
                raise ValueError("No SKILL.md files found there.")
            from concurrent.futures import ThreadPoolExecutor
            with ThreadPoolExecutor(6) as pool:
                texts = list(pool.map(lambda p: gh._get(
                    c, f"/repos/{src.owner}/{src.repo}/contents/{quote(p)}?ref={quote(ref, safe='')}", raw=True).text, paths))
            found = []
            for p, text in zip(paths, texts, strict=True):
                meta, body = parse_skill(text)
                name = gh._name_for(p, meta)
                if gh._name_for(p, meta).startswith("template"):
                    continue
                desc = _description(text, meta) or next(
                    (ln.strip().lstrip("#").strip() for ln in body.splitlines() if ln.strip()), name)[:300]
                ok = bool(name) and bool(body.strip()) and len(body.strip()) <= MAX_SKILL_CHARS
                found.append({"name": name, "description": desc, "path": p, "ok": ok, "installed": name in have,
                              "reason": "" if ok else ("Too long" if body.strip() else "Empty"), "_body": body})
    except (ValueError, httpx.HTTPError) as e:
        raise _wrap(e) from None
    out = {"source": f"{src.owner}/{src.repo}", "ref": ref, "skills": found}
    _CACHE[url] = (time.time(), out)
    return out


def public(found: dict[str, Any]) -> dict[str, Any]:
    have = {s["name"] for s in listing()["skills"]}
    return {**found, "skills": [{**{k: v for k, v in s.items() if not k.startswith("_")}, "installed": s["name"] in have}
                                for s in found["skills"]]}


def install(url: str, names: list[str], bots_value: Any = None) -> dict[str, Any]:
    found = find(url)
    want = set(names)
    cfg = _cfg()
    added = []
    for s in found["skills"]:
        if s["name"] in want and s["ok"]:
            note = f"\n\n<!-- From github.com/{found['source']} ({found['ref']}): {s['path']} -->"
            _write(s["name"], s["description"], s["_body"].strip()[: MAX_SKILL_CHARS - len(note)] + note)
            cfg[s["name"]] = {"source": found["source"], "bots": _bots_value(bots_value), "enabled": True}
            added.append(s["name"])
    if not added:
        raise BotError("Pick at least one skill that can be added.")
    _save_cfg(cfg)
    return {**listing(), "added": added}


# ---- for a bot's turn ----
def for_bot(bid: str) -> list[dict[str, Any]]:
    return [s for s in listing()["skills"] if s["enabled"] and (s["bots"] == "all" or bid in (s["bots"] or []))]


def sync(bid: str, root: Path | None = None) -> list[dict[str, Any]]:
    """Copy the bot's skills into its folder, and take back the ones switched off. Returns the bot's skills."""
    root = root or files_dir(bid)
    mine = for_bot(bid)
    base = root / ".mtrini" / "skills"
    marker = base / MANAGED
    try:
        before = set(json.loads(marker.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        before = set()
    names = {s["name"] for s in mine}
    for gone in before - names:
        if valid_skill_name(gone) and (base / gone).exists():
            shutil.rmtree(base / gone, ignore_errors=True)
    if mine or before:
        base.mkdir(parents=True, exist_ok=True)
    for s in mine:
        (base / s["name"]).mkdir(parents=True, exist_ok=True)
        shutil.copyfile(_store() / s["name"] / "SKILL.md", base / s["name"] / "SKILL.md")
    if mine or before:
        marker.write_text(json.dumps(sorted(names)), encoding="utf-8")
    return mine


INVOKE = re.compile(r"(?:^|\s)/([a-z0-9][a-z0-9-]{0,62})\b")


def context(bid: str, message: str, root: Path | None = None) -> str:
    """The note a bot gets about its skills, with the full text of any skill called with /name."""
    mine = sync(bid, root)
    if not mine:
        return ""
    lines = ["Skills you have (instructions in your folder). When one fits the job, read .mtrini/skills/<name>/SKILL.md "
             "first and follow it. The user can call one with /name."]
    lines += [f"- {s['name']}: {s['description']}" for s in mine[:40]]
    names = {s["name"] for s in mine}
    called = []
    for m in INVOKE.finditer(message or ""):
        if m.group(1) in names and m.group(1) not in called:
            called.append(m.group(1))
    for n in called[:3]:
        got = _read(n)
        if got:
            body = got[1] if len(got[1]) <= IN_PROMPT else got[1][:IN_PROMPT] + f"\n[... read the rest in .mtrini/skills/{n}/SKILL.md]"
            lines.append(f"\nThe user called the skill /{n}. Follow these instructions:\n{body}")
    return "\n".join(lines)
