"""Mtrini Bots as its own app: its own server, port and window.

It shares two things with Mtrini Workspace, on purpose: the engine (this package) and the home folder
(`~/.mtrini`), so a model or key you set up in one app works in the other. Everything else is separate.
Only this app runs bots: the scheduler, Telegram and the starter crew live here, so installing both apps
never runs a routine twice.
"""
from __future__ import annotations

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from .. import bots
from .. import main as _workspace  # for the endpoints both apps offer, and to find the built screens
from .api import router

PORT = 8789

app = FastAPI(title="Mtrini Bots", version=bots.__version__)
# Only this app's own screens may read its answers (a bot's browser picture, its files): not any website.
app.add_middleware(CORSMiddleware, allow_origin_regex=r"https?://(127\.0\.0\.1|localhost|\[::1\]|[\w.-]+\.localhost)(:\d+)?",
                   allow_methods=["*"], allow_headers=["*"], allow_credentials=True)
app.include_router(router)
# The model picker needs these two; they are the same functions Mtrini Workspace serves.
app.add_api_route("/api/providers", _workspace.providers, methods=["GET"])
app.add_api_route("/api/models", _workspace.api_models, methods=["GET"])


LOCAL_HOSTS = {"127.0.0.1", "localhost", "[::1]", "::1"}


def local_origin(origin: str | None) -> bool:
    """True when a request comes from this app's own screens (or from no web page at all)."""
    from urllib.parse import urlparse

    if origin is None:
        return True  # not a browser page: the desktop window's own fetches, curl, MCP clients
    try:
        host = (urlparse(origin).hostname or "").lower()
    except ValueError:
        return False
    return host in LOCAL_HOSTS or host.endswith(".localhost")


@app.middleware("http")
async def _own_address(request, call_next):
    from fastapi.responses import JSONResponse

    from . import crew

    # Bots run commands and drive a browser: a web page open in some other browser must not be able to ask
    # this app to do that. Anything that changes something has to come from the app's own screens.
    if request.method not in ("GET", "HEAD", "OPTIONS") and not local_origin(request.headers.get("origin")):
        return JSONResponse({"detail": "Requests from other websites are not allowed."}, status_code=403)
    crew.remember(str(request.base_url))  # bots reach each other at the address this app really listens on
    return await call_next(request)


@app.get("/api/health")
def health():
    return {"ok": True, "app": "mtrini-bots", "version": bots.__version__}


@app.on_event("startup")
async def _startup():
    from . import runner, telegram

    bots.seed_starters()
    runner.recover()
    runner.start_scheduler()
    telegram.start()


@app.on_event("shutdown")
async def _shutdown():
    from .. import browser
    from . import runner, telegram

    runner.stop_scheduler()
    telegram.stop()
    await browser.close_all()


_DIST = _workspace._DIST


@app.get("/")
def home():
    if _DIST is None or not (_DIST / "bots.html").exists():
        raise HTTPException(404, "The Mtrini Bots screens are not built. Run: npm run build (in frontend)")
    return FileResponse(str(_DIST / "bots.html"))


if _DIST is not None:  # assets, mounted last so it never shadows /api
    from fastapi.staticfiles import StaticFiles

    app.mount("/", StaticFiles(directory=str(_DIST)), name="ui")
