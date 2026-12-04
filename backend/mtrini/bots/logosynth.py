"""Logosynth (logosynth.compiwer.ai): Compiwer AI's free OpenAI-compatible API, as a main provider for bots.

One endpoint, many models, a free key with no account: "Get a free key" asks Logosynth for one and keeps it in
this computer's keychain, so nothing is copied by hand. Added to this app's provider list only.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx

from ..config import get_secret, set_secret, user_dir
from ..providers import ModelInfo, registry
from ..providers.openai_compat import OpenAICompatibleProvider
from . import BotError

SITE = "https://logosynth.compiwer.ai"
BASE = f"{SITE}/v1"
SERVICE = "mtrini-logosynth"
DEFAULT_MODEL = "deepseek-v4.1-flash-free"
META = {"id": "logosynth", "label": "Logosynth", "needsKey": True, "logosynth": True, "defaultModel": DEFAULT_MODEL,
        "hint": "Compiwer AI's free API: one key, many models, a daily allowance. Get a free key in one click, no account."}


class LogosynthProvider(OpenAICompatibleProvider):
    name = "logosynth"

    async def list_models(self, **kw: Any) -> list[ModelInfo]:
        try:
            async with httpx.AsyncClient(timeout=10) as c:
                r = await c.get(f"{BASE}/models")
                r.raise_for_status()
                data = r.json().get("data", [])
        except (httpx.HTTPError, ValueError):
            return [ModelInfo(id=DEFAULT_MODEL, label="DeepSeek V4.1 Flash", provider="logosynth", capabilities={"text": True, "tools": True})]
        return [ModelInfo(id=m["id"], label=m.get("label") or m["id"], provider="logosynth",
                          capabilities={"text": True, "tools": True, "streaming": True}, contextLength=m.get("context_length"))
                for m in data if isinstance(m, dict) and m.get("id")]


def key() -> str:
    return get_secret(user_dir(), SERVICE, "apiKey") or ""


def _build(root: Path, settings: dict[str, Any]) -> LogosynthProvider:
    return LogosynthProvider(base_url=BASE, api_key=get_secret(root, SERVICE, "apiKey") or key())


def register() -> None:
    registry.EXTRA_BUILDERS["logosynth"] = _build
    if META not in registry.EXTRA_META:
        registry.EXTRA_META.insert(0, META)


def status() -> dict[str, Any]:
    return {"connected": bool(key()), "site": SITE}


def get_free_key(client: httpx.Client | None = None) -> dict[str, Any]:
    """Ask Logosynth for a free key (no account), and keep it and its management token in the keychain."""
    c = client or httpx.Client(timeout=20)
    try:
        r = c.post(f"{SITE}/api/keys", json={"label": "Mtrini Bots", "ref": ""})
        data = r.json()
    except (httpx.HTTPError, ValueError):
        raise BotError("Could not reach Logosynth. Check the internet connection and try again.") from None
    finally:
        if client is None:
            c.close()
    k = str(data.get("key") or "")
    if r.status_code >= 400 or not k.startswith("lsai-"):
        msg = (data.get("error") or {}).get("message") if isinstance(data.get("error"), dict) else data.get("error")
        raise BotError(f"Logosynth did not give a key: {str(msg or r.status_code)[:200]}")
    set_secret(user_dir(), SERVICE, "apiKey", k)
    if data.get("manage_token"):
        set_secret(user_dir(), SERVICE, "manageToken", str(data["manage_token"]))
    return status()


def save_key(value: str) -> dict[str, Any]:
    value = value.strip()
    if not value.startswith("lsai-"):
        raise BotError("Logosynth keys start with lsai-.")
    set_secret(user_dir(), SERVICE, "apiKey", value)
    return status()
