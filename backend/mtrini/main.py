"""Mtrini Workspace API: health, providers, models, projects, chat/agent, tools, git, HF."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel

from . import __version__
from . import models as models_mod
from . import project as project_mod
from .agent import engine as agent_engine
from .config import (
    delete_secret,
    forget_provider,
    get_secret,
    load_config,
    provider_settings,
    save_config,
    save_provider_settings,
    saved_providers,
    set_secret,
    workspace_root,
)
from .proc import NO_WINDOW
from .providers import ChatMessage
from .providers.registry import build_provider, provider_meta, supports_reasoning
from .tools import registry as tools_registry

app = FastAPI(title="Mtrini Workspace", version=__version__)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"],
                   allow_headers=["*"], allow_credentials=True)


def _frontend_dist() -> Path | None:
    """Locate the built UI: PyInstaller bundle (_MEIPASS) or repo checkout.

    In an onedir bundle, datas may sit beside _MEIPASS instead of inside it,
    so check the exe directory too — never depend on the working directory.
    """
    import sys

    candidates = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "frontend" / "dist")
        candidates.append(Path(meipass).parent / "frontend" / "dist")
    if getattr(sys, "frozen", False):
        candidates.append(Path(sys.executable).resolve().parent / "frontend" / "dist")
    here = Path(__file__).resolve()
    candidates += [here.parent.parent.parent / "frontend" / "dist",  # repo: backend/../frontend/dist
                   Path.cwd() / "frontend" / "dist"]
    for c in candidates:
        if (c / "index.html").exists():
            return c
    return None


_DIST = _frontend_dist()
if getattr(sys, "frozen", False):  # frozen desktop app: record UI resolution for diagnostics
    try:
        with open(os.path.join(os.path.expanduser("~"), "mtrini-desktop.log"), "a", encoding="utf-8") as _f:
            _f.write(f"_DIST={_DIST} _MEIPASS={getattr(sys, '_MEIPASS', None)} "
                     f"exe={Path(sys.executable).resolve().parent}\n")
    except Exception:
        pass
# NOTE: the UI is mounted at the END of this file, after all /api routes,
# so the catch-all static mount never shadows the API.


def root(explicit: str | None = None) -> Path:
    return workspace_root(explicit)


# ---- health / meta ----

@app.get("/api/health")
def health():
    return {"ok": True, "version": __version__, "product": "Mtrini Workspace",
            "vendor": "Compiwer AI"}


@app.get("/api/about")
def about():
    return {"product": "Mtrini Workspace", "vendor": "Compiwer AI",
            "tagline": "Your AI. Your code. Your workspace.",
            "vendorTagline": "Building AI For Everyone.",
            "version": __version__, "license": "Apache-2.0"}


@app.get("/api/runtimes")
def runtimes():
    return models_mod.detect_runtimes()


# ---- providers ----

@app.get("/api/providers")
def providers(workspace: str | None = None):
    r = root(workspace)
    out = []
    saved = saved_providers()
    for m in provider_meta():
        pid = m["id"]
        if m.get("free"):
            connected = True
        elif m.get("agentCli"):  # your own Claude Code / Codex / Gemini CLI: ready once it's installed
            connected = bool(m.get("installed"))
        elif pid == "huggingface":
            connected = bool(get_secret(r, "mtrini-hf", "token"))
        elif m.get("needsKey"):
            connected = bool(get_secret(r, f"mtrini-{pid}", "apiKey"))
        else:  # local servers: connected once you saved them in Settings
            connected = pid in saved or bool(load_config(r).get(f"provider.{pid}"))
        out.append({**m, "configured": connected, "kind": m.get("kind", "chat")})
    # local endpoint liveness
    return {"providers": out}


class ProviderConfig(BaseModel):
    provider: str
    apiKey: str | None = None
    baseUrl: str | None = None
    model: str | None = None
    apiVersion: str | None = None
    workspace: str | None = None


@app.post("/api/providers/configure")
def configure_provider(cfg: ProviderConfig):
    r = root(cfg.workspace)
    if cfg.apiKey:
        svc = "mtrini-hf" if cfg.provider == "huggingface" else f"mtrini-{cfg.provider}"
        acct = "token" if cfg.provider == "huggingface" else "apiKey"
        where = set_secret(r, svc, acct, cfg.apiKey)
    else:
        where = "unchanged"
    patch = {k: v for k, v in (("baseUrl", cfg.baseUrl), ("model", cfg.model), ("apiVersion", cfg.apiVersion))
             if v is not None}
    save_provider_settings(cfg.provider, patch)  # kept for every project, not just this one
    return {"ok": True, "stored": where}


class CustomProviderBody(BaseModel):
    label: str
    baseUrl: str
    apiKey: str | None = None
    workspace: str | None = None


@app.post("/api/providers/custom")
def add_custom_provider(body: CustomProviderBody):
    """Add one of your own OpenAI-compatible providers. You can add as many as you like."""
    import re as _re

    label, url = body.label.strip(), body.baseUrl.strip().rstrip("/")
    if not label:
        raise HTTPException(400, "Give the provider a name")
    if not _re.match(r"^https?://[^\s/]+", url):
        raise HTTPException(400, "Base URL must start with http:// or https://")
    slug = _re.sub(r"[^a-z0-9]+", "-", label.lower()).strip("-")[:32] or "provider"
    taken = {m["id"] for m in provider_meta()}
    pid, n = f"custom-{slug}", 2
    while pid in taken:
        pid, n = f"custom-{slug}-{n}", n + 1
    save_provider_settings(pid, {"label": label, "baseUrl": url, "custom": True})
    if body.apiKey:
        set_secret(root(body.workspace), f"mtrini-{pid}", "apiKey", body.apiKey)
    return {"id": pid, "label": label, "baseUrl": url}


@app.delete("/api/providers/custom/{pid}")
def delete_custom_provider(pid: str, workspace: str | None = None):
    if not pid.startswith("custom-"):
        raise HTTPException(400, "Not a custom provider")
    delete_secret(root(workspace), f"mtrini-{pid}", "apiKey")
    forget_provider(pid)
    return {"ok": True}


# ---- Mtrini account (optional; needed for the phone app and sync) ----

def _account_call(fn, *a):

    try:
        return fn(*a)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except RuntimeError as e:
        raise HTTPException(503, str(e))
    except Exception as e:  # cloud unreachable or returned an error
        raise HTTPException(502, f"Mtrini Cloud didn't answer: {str(e)[:200]}") from None


# ---- automatic updates ----

@app.get("/api/update")
def api_update():
    from . import updater

    return updater.status()


@app.post("/api/update/check")
def api_update_check():
    from . import updater

    return updater.check(download=updater.enabled())


class UpdateSettingsBody(BaseModel):
    auto: bool


@app.post("/api/update/settings")
def api_update_settings(body: UpdateSettingsBody):
    from . import updater

    updater.set_enabled(body.auto)
    return updater.status()


@app.post("/api/update/restart")
def api_update_restart():
    """Install the downloaded update now and reopen the app (Windows), or swap the AppImage."""
    import threading as _th

    from . import updater

    if not updater.apply(relaunch=True):
        raise HTTPException(409, "No update is ready to install.")
    _th.Timer(1.0, lambda: os._exit(0)).start()  # let this response reach the window, then quit
    return {"ok": True}


@app.get("/api/account")
def api_account():
    from . import account as _acc

    return _account_call(_acc.status)


class AccountLoginBody(BaseModel):
    provider: str = ""
    link: bool = False


@app.post("/api/account/login")
def api_account_login(body: AccountLoginBody):
    from . import account as _acc

    return _account_call(_acc.start_login, body.provider, body.link)


@app.post("/api/account/poll/{login_id}")
def api_account_poll(login_id: str):
    from . import account as _acc
    from . import cloud_sync as _sync
    from . import remote as _remote

    res = _account_call(_acc.poll_login, login_id)
    if isinstance(res, dict) and res.get("status") == "done":
        _remote.restart()  # signed in: connect the bridge if remote access is on
        _sync.restart()  # and save sessions to the cloud
    return res


@app.delete("/api/account/login/{login_id}")
def api_account_cancel(login_id: str):
    from . import account as _acc

    _acc.cancel_login(login_id)
    return {"ok": True}


@app.post("/api/account/logout")
def api_account_logout():
    from . import account as _acc
    from . import cloud_sync as _sync
    from . import remote as _remote

    _remote.stop()
    _sync.stop()
    _acc.logout()
    return {"ok": True}


# ---- remote access (a paired phone uses this PC through Mtrini Cloud; never reachable from the phone)

@app.on_event("startup")
def _remote_startup():
    from . import cloud_sync as _sync
    from . import remote as _remote

    _remote.start()
    _sync.start()


@app.get("/api/remote")
def api_remote():
    from . import remote as _remote

    return _remote.status()


class RemoteSettingsBody(BaseModel):
    enabled: bool


@app.post("/api/remote/settings")
def api_remote_settings(body: RemoteSettingsBody):
    from . import remote as _remote

    return _remote.set_enabled(body.enabled)


@app.post("/api/remote/pair/{phone_id}/approve")
def api_remote_approve(phone_id: str):
    from . import remote as _remote

    try:
        return _remote.approve_pairing(phone_id)
    except ValueError as e:
        raise HTTPException(410, str(e))


@app.post("/api/remote/pair/{phone_id}/deny")
def api_remote_deny(phone_id: str):
    from . import remote as _remote

    return _remote.deny_pairing(phone_id)


class RemoteAutoBody(BaseModel):
    allow: bool


@app.post("/api/remote/devices/{phone_id}/auto")
def api_remote_auto(phone_id: str, body: RemoteAutoBody):
    from . import remote as _remote

    return _remote.set_allow_auto(phone_id, body.allow)


@app.post("/api/remote/devices/{phone_id}/full")
def api_remote_full(phone_id: str, body: RemoteAutoBody):
    from . import remote as _remote

    return _remote.set_full(phone_id, body.allow)


@app.delete("/api/remote/devices/{phone_id}")
def api_remote_forget(phone_id: str):
    from . import remote as _remote

    return _remote.forget(phone_id)


class RemoteProjectBody(BaseModel):
    path: str
    share: bool


@app.post("/api/remote/projects")
def api_remote_projects(body: RemoteProjectBody):
    from . import remote as _remote

    return _remote.share_project(body.path, body.share)


# ---- cloud sync (sessions saved to Mtrini Cloud) and Mtrini Mail

@app.get("/api/cloud/sync")
def api_cloud_sync():
    from . import cloud_sync as _sync

    return _sync.status()


@app.post("/api/cloud/sync")
def api_cloud_sync_set(body: RemoteSettingsBody):
    from . import cloud_sync as _sync

    return _sync.set_enabled(body.enabled)


class WorkspacesBody(BaseModel):
    paths: list[str] = []


@app.post("/api/cloud/workspaces")
def api_cloud_workspaces(body: WorkspacesBody):
    """Projects the interface remembers (recent folders): their sessions get saved to the cloud too."""
    from . import cloud_sync as _sync
    from . import threads as _t

    for p in body.paths[:50]:
        r = Path(p).expanduser()
        if (r / ".mtrini" / "threads").is_dir():
            _t._remember(r)
    _sync.nudge()
    return {"workspaces": _t.known_workspaces()}


@app.api_route("/api/mail", methods=["GET", "POST"])
@app.api_route("/api/mail/{rest:path}", methods=["GET", "POST", "DELETE"])
async def api_mail(request: Request, rest: str = ""):
    """Mtrini Mail lives in Mtrini Cloud; the app reaches it with this PC's sign-in."""
    from . import account as _acc

    token = _acc._token()
    if not token:
        raise HTTPException(401, "Sign in to use Mtrini Mail.")
    path = "/mail" + (f"/{rest}" if rest else "")
    async with httpx.AsyncClient(base_url=_acc.cloud_url(), timeout=30) as c:
        r = await c.request(request.method, path, params=dict(request.query_params), content=await request.body(),
                            headers={"authorization": f"Bearer {token}", "content-type": "application/json"})
    return Response(r.content, status_code=r.status_code, media_type="application/json")


@app.post("/api/account/devices/{device_id}/revoke")
def api_account_revoke(device_id: str):
    from . import account as _acc

    return _account_call(_acc.revoke_device, device_id)


@app.delete("/api/account/identities/{provider}")
def api_account_unlink(provider: str):
    from . import account as _acc

    return _account_call(_acc.unlink, provider)


@app.delete("/api/account")
def api_account_delete():
    from . import account as _acc
    from . import cloud_sync as _sync
    from . import remote as _remote

    _remote.stop()
    _sync.stop()
    _account_call(_acc.delete_account)
    return {"ok": True}


@app.post("/api/providers/disconnect")
def disconnect_provider(body: dict):
    r = root(body.get("workspace"))
    pid = body.get("provider", "")
    if pid == "huggingface":
        delete_secret(r, "mtrini-hf", "token")
    else:
        delete_secret(r, f"mtrini-{pid}", "apiKey")
    forget_provider(pid)
    return {"ok": True}


@app.get("/api/models")
def api_models(provider: str = "local", workspace: str | None = None):
    r = root(workspace)
    p = build_provider(provider, r, provider_settings(r, provider))
    import anyio

    async def _go():
        return await p.list_models()

    try:
        models = anyio.run(_go)
        return {"models": [{"id": m.id, "label": m.label, "provider": m.provider,
                            "capabilities": {**m.capabilities, "reasoning": supports_reasoning(provider, m.id)},
                            "contextLength": m.contextLength}
                           for m in models]}
    except Exception as e:
        raise HTTPException(502, f"Provider error: {e}")


@app.get("/api/usage")
def api_usage(provider: str, workspace: str | None = None):
    """Remaining free-model allowance for this install, shown next to the model menu."""
    r = root(workspace)
    p = build_provider(provider, r, provider_settings(r, provider))
    get_usage = getattr(p, "usage", None)
    if not callable(get_usage):
        return {"usage": None}
    import anyio

    try:
        return {"usage": anyio.run(get_usage)}
    except Exception:
        return {"usage": None}


# ---- local model registry ----

@app.get("/api/registry")
def registry(workspace: str | None = None):
    return {"models": models_mod.list_models(root(workspace))}


@app.post("/api/registry")
def registry_add(body: dict):
    r = root(body.get("workspace"))
    models_mod.upsert(r, body)
    return {"ok": True}


@app.get("/api/local/endpoint")
async def endpoint_status(baseUrl: str, workspace: str | None = None):
    return await models_mod.check_endpoint(baseUrl)


# ---- Hugging Face ----

@app.get("/api/hf/whoami")
def hf_whoami(workspace: str | None = None):
    from .providers.huggingface import HuggingFaceProvider

    tok = get_secret(root(workspace), "mtrini-hf", "token") or ""
    return HuggingFaceProvider(token=tok).whoami()


@app.get("/api/hf/search")
def hf_search(q: str, limit: int = 20, workspace: str | None = None):
    from .providers.huggingface import HuggingFaceProvider

    tok = get_secret(root(workspace), "mtrini-hf", "token") or ""
    try:
        return {"results": HuggingFaceProvider(token=tok).search(q, limit)}
    except Exception as e:
        raise HTTPException(502, str(e)[:500])


@app.get("/api/hf/details")
def hf_details(repo: str, workspace: str | None = None):
    from .providers.huggingface import HuggingFaceProvider

    tok = get_secret(root(workspace), "mtrini-hf", "token") or ""
    try:
        return HuggingFaceProvider(token=tok).details(repo)
    except Exception as e:
        raise HTTPException(502, str(e)[:500])


class DownloadFileBody(BaseModel):
    repo: str
    filename: str
    workspace: str | None = None


@app.post("/api/hf/download-file")
def hf_download_file(body: DownloadFileBody):
    """Download ONE file (e.g. a single .gguf) — size is reported before/after."""
    from huggingface_hub import hf_hub_download

    r = root(body.workspace)
    tok = get_secret(r, "mtrini-hf", "token")
    try:
        path = hf_hub_download(repo_id=body.repo, filename=body.filename, token=tok,
                               local_dir=str(r / ".mtrini" / "models" / body.repo.replace("/", "__")))
        size = Path(path).stat().st_size
        models_mod.upsert(r, {"id": f"{body.repo}:{body.filename}", "provider": "huggingface",
                              "format": "gguf" if body.filename.endswith(".gguf") else "file",
                              "status": "ready", "path": path})
        return {"ok": True, "path": path, "bytes": size, "mb": round(size / 1e6, 1)}
    except Exception as e:
        raise HTTPException(502, str(e)[:800])


@app.post("/api/hf/download")
def hf_download(body: dict):
    r = root(body.get("workspace"))
    tok = get_secret(r, "mtrini-hf", "token")
    try:
        res = models_mod.download_snapshot(r, body["repo"], tok)
        models_mod.upsert(r, {"id": body["repo"], "provider": "huggingface",
                              "format": "snapshot", "status": "ready", "path": res["path"]})
        return {"ok": True, **res}
    except Exception as e:
        raise HTTPException(502, str(e)[:800])


# ---- projects / files ----

@app.get("/api/project")
def project(workspace: str | None = None):
    r = root(workspace)
    cfg = load_config(r)
    return {"root": str(r), "config": cfg,
            "instructions": project_mod.load_instructions(r),
            "skills": project_mod.list_skills(r), "agents": project_mod.list_agents(r)}


@app.get("/api/skills")
def skills_list(workspace: str | None = None):
    return {"skills": project_mod.list_skills(root(workspace))}


@app.get("/api/skills/library")
def skills_library(workspace: str | None = None):
    from .project import library

    have = {s["name"] for s in project_mod.list_skills(root(workspace))}
    return {"categories": list(library.CATEGORIES),
            "skills": [{**s, "installed": s["name"] in have} for s in library.library()]}


class LibraryAddBody(BaseModel):
    names: list[str]
    scope: str = "project"
    workspace: str | None = None


@app.post("/api/skills/library")
def skills_library_add(body: LibraryAddBody):
    from .project import library

    if body.scope not in project_mod.SKILL_SCOPES:
        raise HTTPException(400, "scope must be 'project' or 'global'")
    added = []
    for name in body.names:
        s = library.get(name)
        if s:
            project_mod.write_skill(root(body.workspace), s["name"], s["description"], s["content"], body.scope)
            added.append(name)
    return {"added": added}


class SkillImportBody(BaseModel):
    url: str
    names: list[str] = []
    scope: str = "project"
    overwrite: bool = False
    workspace: str | None = None


@app.post("/api/skills/import/preview")
def skills_import_preview(body: SkillImportBody):
    from .project import skill_import

    try:
        return skill_import.public(skill_import.preview(root(body.workspace), body.url))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except httpx.HTTPError as e:
        raise HTTPException(502, f"Could not reach GitHub: {e}")


@app.post("/api/skills/import")
def skills_import(body: SkillImportBody):
    from .project import skill_import

    if body.scope not in project_mod.SKILL_SCOPES:
        raise HTTPException(400, "scope must be 'project' or 'global'")
    try:
        return skill_import.install(root(body.workspace), body.url, body.names, body.scope, body.overwrite)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except httpx.HTTPError as e:
        raise HTTPException(502, f"Could not reach GitHub: {e}")


@app.get("/api/skills/{name}")
def skill(name: str, workspace: str | None = None):
    try:
        text = project_mod.read_skill(root(workspace), name)
    except FileNotFoundError:
        raise HTTPException(404, "Skill not found")
    meta, body = project_mod.parse_skill(text)
    return {"name": name, "content": text, "description": meta.get("description", ""), "body": body}


class SkillBody(BaseModel):
    name: str
    description: str
    content: str
    scope: str = "project"
    workspace: str | None = None


@app.post("/api/skills")
def skill_save(body: SkillBody):
    if body.scope not in project_mod.SKILL_SCOPES:
        raise HTTPException(400, "scope must be 'project' or 'global'")
    try:
        path = project_mod.write_skill(root(body.workspace), body.name, body.description, body.content, body.scope)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True, "name": body.name, "scope": body.scope, "path": str(path)}


@app.delete("/api/skills/{name}")
def skill_delete(name: str, scope: str = "project", workspace: str | None = None):
    if scope not in project_mod.SKILL_SCOPES:
        raise HTTPException(400, "scope must be 'project' or 'global'")
    if not project_mod.delete_skill(root(workspace), name, scope):
        raise HTTPException(404, "Skill not found")
    return {"ok": True}


class ExecBody(BaseModel):
    tool: str
    args: dict[str, Any] = {}
    workspace: str | None = None


@app.post("/api/tools/execute")
async def tools_execute(body: ExecBody):
    r = root(body.workspace)
    tool = tools_registry.BY_NAME.get(body.tool)
    if tool is None:
        raise HTTPException(404, "Unknown tool")
    res = await tool.run(r, body.args)
    return {"ok": res.ok, "output": res.output, "error": res.error, "durationMs": res.durationMs}


@app.get("/api/git/status")
def git_status(workspace: str | None = None):
    import anyio

    async def _go():
        return await tools_registry.BY_NAME["git_status"].run(root(workspace), {})
    res = anyio.run(_go)
    return {"ok": res.ok, "output": res.output, "error": res.error}


@app.get("/api/git/diff")
def git_diff(path: str = ".", cached: bool = False, workspace: str | None = None):
    import subprocess as _sp

    args = ["git", "diff", "--cached" if cached else "--", path] if cached else ["git", "diff", "--", path]
    try:
        p = _sp.run(args, cwd=str(root(workspace)), capture_output=True, text=True, timeout=30, **NO_WINDOW)
        return {"ok": p.returncode == 0, "output": {"stdout": p.stdout[-20000:], "stderr": p.stderr[-5000:]}}
    except Exception as e:
        return {"ok": False, "error": str(e)[:300]}


class CommitBody(BaseModel):
    message: str
    workspace: str | None = None


@app.post("/api/git/commit")
def git_commit(body: CommitBody):
    import subprocess as _sp

    if not body.message.strip():
        raise HTTPException(400, "Commit message is empty")
    try:
        p = _sp.run(["git", "commit", "-m", body.message.strip()], cwd=str(root(body.workspace)),
                    capture_output=True, text=True, timeout=60, **NO_WINDOW)
    except Exception as e:
        raise HTTPException(500, str(e)[:300])
    if p.returncode != 0:
        raise HTTPException(422, (p.stdout + p.stderr)[-800:])
    return {"ok": True, "output": p.stdout[-2000:]}


class ModelBody(BaseModel):
    provider: str = "local"
    model: str = ""
    text: str = ""
    workspace: str | None = None


def _model_provider(r: Path, provider: str):
    from .providers import agent_cli

    if provider in agent_cli.CLIS:
        raise HTTPException(400, "Pick a chat model for this (your CLI agents can't answer one-off requests).")
    try:
        return build_provider(provider, r, provider_settings(r, provider))
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/api/git/commit-message")
async def git_commit_message(body: ModelBody):
    """Write a commit message for the staged changes (or the unstaged ones if nothing is staged)."""
    from . import extras

    r = root(body.workspace)
    p = _model_provider(r, body.provider)
    try:
        return await extras.commit_message(r, p, body.model)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, agent_engine.friendly_error(e))


@app.post("/api/prompt/improve")
async def prompt_improve(body: ModelBody):
    from . import extras

    if not body.text.strip():
        raise HTTPException(400, "Nothing to improve")
    r = root(body.workspace)
    p = _model_provider(r, body.provider)
    try:
        return {"text": await extras.improve_prompt(p, body.model, body.text)}
    except Exception as e:
        raise HTTPException(502, agent_engine.friendly_error(e))


@app.get("/api/threads/{tid}/export")
def thread_export(tid: str, format: str = "html", workspace: str | None = None):
    """A thread as a shareable HTML page, Markdown or JSON (tool outputs left out)."""
    from . import extras

    if format not in ("html", "md", "json"):
        raise HTTPException(400, "format must be html, md or json")
    try:
        name, content, media = extras.export_thread(root(workspace), tid, format)
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "thread not found")
    return Response(content, media_type=f"{media}; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


# ---- agent swarm ----

class SwarmPlanBody(BaseModel):
    goal: str
    provider: str = "local"
    model: str = ""
    count: int = 3
    workspace: str | None = None


class SwarmStartBody(BaseModel):
    goal: str
    mode: str = "split"  # split | best
    permission: str = "auto"  # auto | readonly
    agents: list[dict[str, str]] = []  # [{task, provider, model}]
    workspace: str | None = None


def _swarm(sid: str):
    from . import swarm

    try:
        return swarm.get(sid)
    except KeyError:
        raise HTTPException(404, "swarm not found")


@app.get("/api/swarm")
def swarm_list(workspace: str | None = None):
    from . import swarm

    return {"swarms": swarm.list_for(root(workspace)), "maxAgents": swarm.MAX_AGENTS}


@app.post("/api/swarm/plan")
async def swarm_plan(body: SwarmPlanBody):
    """Split a goal into independent parts, one per agent (you can edit them before starting)."""
    from . import swarm

    if not body.goal.strip():
        raise HTTPException(400, "Write the goal first")
    r = root(body.workspace)
    p = _model_provider(r, body.provider)
    try:
        return {"tasks": await swarm.plan(r, p, body.model, body.goal, body.count)}
    except Exception as e:
        raise HTTPException(502, agent_engine.friendly_error(e))


@app.post("/api/swarm")
async def swarm_start(body: SwarmStartBody):
    from . import swarm

    try:
        sw = swarm.start(root(body.workspace), body.goal, body.mode, body.agents, body.permission)
    except swarm.SwarmError as e:
        raise HTTPException(400, str(e))
    return sw.to_dict()


@app.get("/api/swarm/{sid}")
def swarm_get(sid: str):
    return _swarm(sid).to_dict()


@app.get("/api/swarm/{sid}/diff/{n}")
def swarm_diff(sid: str, n: int):
    from . import swarm

    sw = _swarm(sid)
    if not 0 <= n < len(sw.workers):
        raise HTTPException(404, "no such agent")
    return {"diff": swarm.diff(sw, n)}


@app.post("/api/swarm/{sid}/merge/{n}")
def swarm_merge(sid: str, n: int):
    from . import swarm

    sw = _swarm(sid)
    if not 0 <= n < len(sw.workers):
        raise HTTPException(404, "no such agent")
    try:
        return swarm.merge(sw, n)
    except swarm.SwarmError as e:
        raise HTTPException(409, str(e))


@app.post("/api/swarm/{sid}/discard/{n}")
def swarm_discard(sid: str, n: int):
    from . import swarm

    sw = _swarm(sid)
    if not 0 <= n < len(sw.workers):
        raise HTTPException(404, "no such agent")
    swarm.discard(sw, n)
    return sw.to_dict()


@app.post("/api/swarm/{sid}/stop")
def swarm_stop(sid: str):
    from . import swarm

    swarm.stop(_swarm(sid))
    return {"ok": True}


@app.delete("/api/swarm/{sid}")
def swarm_delete(sid: str):
    from . import swarm

    swarm.remove(_swarm(sid))
    return {"ok": True}


# ---- agent memory ----

class MemoryBody(BaseModel):
    scope: str = "project"
    text: str = ""
    workspace: str | None = None


@app.get("/api/memory")
def memory_get(workspace: str | None = None):
    from . import memory

    r = root(workspace)
    return {s: {"text": memory.read(r, s), "path": str(memory.path(r, s))} for s in ("project", "user")}


@app.post("/api/memory")
def memory_save(body: MemoryBody):
    from . import memory

    if body.scope not in ("project", "user"):
        raise HTTPException(400, "scope must be project or user")
    if memory.SECRET.search(body.text):
        raise HTTPException(400, "That looks like a secret (a key, token or password). Remove it first.")
    memory.write(root(body.workspace), body.scope, body.text)
    return {"ok": True}


@app.post("/api/project/open")
def open_project_folder(body: dict):
    """Reveal the workspace in the OS file manager (real, non-blocking)."""
    import subprocess as _sp
    import sys as _sys

    r = root(body.get("workspace"))
    try:
        if _sys.platform == "win32":
            os.startfile(str(r))  # type: ignore[attr-defined]
        elif _sys.platform == "darwin":
            _sp.Popen(["open", str(r)])
        else:
            _sp.Popen(["xdg-open", str(r)])
    except Exception as e:
        raise HTTPException(500, str(e)[:300])
    return {"ok": True, "root": str(r)}


# ---- threads ----

@app.get("/api/threads")
def api_threads(workspace: str | None = None):
    from . import threads as _t

    return {"threads": _t.list_threads(root(workspace))}


class ThreadBody(BaseModel):
    title: str = "Untitled"
    workspace: str | None = None


@app.post("/api/threads")
def api_create_thread(body: ThreadBody):
    from . import threads as _t

    return _t.create_thread(root(body.workspace), body.title, body.workspace)


@app.get("/api/threads/{tid}")
def api_get_thread(tid: str, workspace: str | None = None):
    from . import threads as _t

    try:
        return _t.get_thread(root(workspace), tid)
    except FileNotFoundError:
        raise HTTPException(404, "thread not found")


class ThreadMsgBody(BaseModel):
    role: str
    content: str
    workspace: str | None = None


@app.post("/api/threads/{tid}/messages")
def api_append_thread_msg(tid: str, body: ThreadMsgBody):
    from . import threads as _t

    try:
        return _t.append_message(root(body.workspace), tid, body.role, body.content)
    except FileNotFoundError:
        raise HTTPException(404, "thread not found")


# ---- automations ----

@app.get("/api/automations")
def api_auto_list(workspace: str | None = None):
    from . import threads as _t

    return {"automations": _t.list_automations(root(workspace))}


class AutoBody(BaseModel):
    name: str
    prompt: str
    workspace: str | None = None


@app.post("/api/automations")
def api_auto_save(body: AutoBody):
    from . import threads as _t

    if not body.name.strip() or not body.prompt.strip():
        raise HTTPException(400, "name and prompt required")
    return _t.save_automation(root(body.workspace), body.name, body.prompt)


@app.delete("/api/automations/{aid}")
def api_auto_delete(aid: str, workspace: str | None = None):
    from . import threads as _t

    return {"ok": _t.delete_automation(root(workspace), aid)}


class AutoRunBody(BaseModel):
    workspace: str | None = None


@app.post("/api/automations/{aid}/run")
def api_auto_run(aid: str, body: AutoRunBody):
    """Run an automation: creates a thread seeded with its prompt. The client
    then drives the agent SSE loop against that thread."""
    from . import threads as _t

    auto = next((a for a in _t.list_automations(root(body.workspace)) if a.get("id") == aid), None)
    if auto is None:
        raise HTTPException(404, "automation not found")
    r = root(body.workspace)
    th = _t.create_thread(r, auto["name"])  # the agent records the prompt when the client sends it
    return {"thread": th, "prompt": auto["prompt"]}



# ---- chat + agent (SSE) ----

class ChatBody(BaseModel):
    provider: str = "local"
    model: str = ""
    messages: list[dict[str, Any]] = []
    workspace: str | None = None
    effort: str = "off"


@app.post("/api/chat")
async def chat(body: ChatBody):
    r = root(body.workspace)
    try:
        p = build_provider(body.provider, r, provider_settings(r, body.provider))
    except ValueError as e:
        raise HTTPException(400, str(e))
    msgs = [ChatMessage(role=m.get("role", "user"), content=str(m.get("content", "")))
            for m in body.messages]

    async def gen():
        try:
            async for ev in p.stream(body.model, msgs, effort=body.effort):
                yield f"data: {json.dumps(ev)}\n\n"
        except Exception as e:
            yield f"data: {json.dumps({'error': agent_engine.friendly_error(e)})}\n\n"
    return StreamingResponse(gen(), media_type="text/event-stream")


class AgentBody(BaseModel):
    provider: str = "local"
    model: str = ""
    message: str = ""
    history: list[dict[str, Any]] = []
    permissionMode: str = "ask"
    workspace: str | None = None
    effort: str = "off"
    useSkills: bool = True  # include skills in the agent's context
    useInstructions: bool = True  # include .mtrini/instructions.md
    approve: dict[str, Any] | None = None  # legacy: {tool, args} — run one approved tool, no resume
    threadId: str | None = None  # keeps the agent's session (tool history, approvals) between requests
    resume: dict[str, Any] | None = None  # answer a paused turn: {decision, mode?, feedback?}
    images: list[dict[str, str]] = []  # [{mime, data(base64)}] attached to this message


def _provider_settings(r: Path, provider: str) -> dict:
    return provider_settings(r, provider)


@app.post("/api/agent")
async def agent(body: AgentBody):
    r = root(body.workspace)
    if body.approve and not body.threadId:
        res = await agent_engine.run_approved_tool(r, body.approve.get("tool", ""), body.approve.get("args", {}),
                                                   body.approve.get("mcp"))
        return res
    settings = _provider_settings(r, body.provider)
    # Project instructions go into the session's system prompt (set once, on the first turn);
    # skills invoked in this message travel with the message itself.
    instr = project_mod.load_instructions(r) if body.useInstructions else ""
    system_extra = f"Project instructions (.mtrini/instructions.md):\n{instr}" if instr else ""
    context = project_mod.skill_context(r, body.message) if body.useSkills and not body.resume else ""
    images = [im for im in body.images if im.get("mime", "").startswith("image/") and im.get("data")][:8]

    async def gen():
        async for ev in agent_engine.run_agent(
                r, body.provider, body.model, body.message, list(body.history),
                body.permissionMode, settings, effort=body.effort, thread_id=body.threadId,
                resume=body.resume, images=images, system_extra=system_extra, context=context):
            yield f"data: {json.dumps(ev, default=str)}\n\n"
    return StreamingResponse(gen(), media_type="text/event-stream")


class ThreadOpBody(BaseModel):
    threadId: str
    workspace: str | None = None
    turn: int = 0
    files: bool = True
    conversation: bool = True
    provider: str = "local"
    model: str = ""


@app.get("/api/agent/session/{tid}")
def api_agent_session(tid: str, workspace: str | None = None):
    from .agent import checkpoints as _cp
    from .agent import permissions as _p
    from .agent import session as _s

    r = root(workspace)
    s = _s.load(r, tid)
    pending = None
    if s.pending:  # enough to redraw the approval or plan card after reopening the thread
        if s.pending.get("kind") == "plan":
            pending = {"kind": "plan", "plan": s.pending.get("plan", "")}
        else:
            call = s.pending["calls"][s.pending["index"]]
            args = agent_engine._parse_args(call.get("arguments"))
            destructive = getattr(tools_registry.BY_NAME.get(call["name"]), "permission", "") == "destructive"
            pending = {"kind": "tool", "tool": call["name"], "args": args, "id": call["id"],
                       "rule": None if destructive else _p.rule_for(call["name"], args)}
    return {"todos": s.todos, "mode": s.mode, "turn": s.turn, "pending": pending,
            "checkpoints": _cp.list_turns(r, tid)}


@app.post("/api/agent/rewind")
def api_rewind(body: ThreadOpBody):
    """Rewind a thread to just before `turn`: restore files the agent changed and/or drop the turns."""
    from . import threads as _t
    from .agent import checkpoints as _cp
    from .agent import session as _s

    r = root(body.workspace)
    out: dict[str, Any] = {"files": None, "prompt": ""}
    if body.files:
        out["files"] = _cp.rewind(r, body.threadId, body.turn)
    if body.conversation:
        s = _s.load(r, body.threadId)
        idx = s.turn_index.get(str(body.turn))
        if idx is not None:
            s.messages = s.messages[:idx]
            s.turn_index = {t: i for t, i in s.turn_index.items() if int(t) < body.turn}
        s.pending = None
        s.todos = []
        s.turn = max(0, body.turn - 1)
        s.save(r)
        try:
            th = _t.get_thread(r, body.threadId)
            msgs = th.get("messages", [])
            cut = next((i for i, m in enumerate(msgs) if m.get("role") == "user"
                        and int(m.get("turn") or 0) >= body.turn), None)
            if cut is not None:
                out["prompt"] = msgs[cut].get("content", "")
                th["messages"] = msgs[:cut]
                _t.save_thread(r, th)
        except FileNotFoundError:
            pass
    return out


@app.post("/api/agent/compact")
async def api_compact(body: ThreadOpBody):
    r = root(body.workspace)
    try:
        return await agent_engine.compact_session(r, body.threadId, body.provider, body.model,
                                                  _provider_settings(r, body.provider))
    except Exception as e:
        raise HTTPException(502, agent_engine.friendly_error(e))


# ---- hooks, permission rules, web search settings ----

@app.get("/api/hooks")
def api_hooks(workspace: str | None = None):
    from .agent import hooks as _h

    return _h.status(root(workspace))


@app.post("/api/hooks/trust")
def api_hooks_trust(body: dict):
    from .agent import hooks as _h

    return _h.trust(root(body.get("workspace")))


@app.get("/api/permissions")
def api_permissions(workspace: str | None = None):
    from .agent import permissions as _p

    return {"allow": _p.load_rules(root(workspace))}


@app.post("/api/permissions")
def api_permissions_save(body: dict):
    from .agent import permissions as _p

    rules = [str(x) for x in body.get("allow", []) if str(x).strip()]
    _p.save_rules(root(body.get("workspace")), rules)
    return {"allow": _p.load_rules(root(body.get("workspace")))}


@app.get("/api/websearch")
def api_websearch(workspace: str | None = None):
    from .tools.web import search_config

    c = search_config(root(workspace))
    return {"provider": c["provider"], "baseUrl": c["baseUrl"], "hasKey": bool(c["key"])}


class WebSearchBody(BaseModel):
    provider: str = ""
    apiKey: str | None = None
    baseUrl: str = ""
    workspace: str | None = None


@app.post("/api/websearch")
def api_websearch_save(body: WebSearchBody):
    from .tools.web import SEARCH_PROVIDERS

    if body.provider and body.provider not in SEARCH_PROVIDERS:
        raise HTTPException(400, "unknown search provider")
    r = root(body.workspace)
    if body.apiKey and body.provider in ("brave", "tavily"):
        set_secret(r, f"mtrini-search-{body.provider}", "apiKey", body.apiKey)
    cfg = load_config(r)
    cfg["webSearch"] = {"provider": body.provider, "baseUrl": body.baseUrl.strip()}
    save_config(r, cfg)
    return api_websearch(body.workspace)


# ---- terminal:dumb exec over REST (PTY streams via WebSocket in future) ----

class TermBody(BaseModel):
    command: str
    cwd: str | None = None
    timeout: float = 120
    workspace: str | None = None


@app.post("/api/terminal/exec")
async def terminal_exec(body: TermBody):
    r = root(body.workspace)
    res = await tools_registry.BY_NAME["execute_command"].run(
        r, {"command": body.command, "cwd": body.cwd or str(r), "timeout": body.timeout})
    return {"ok": res.ok, "output": res.output, "error": res.error}


class StageBody(BaseModel):
    paths: list[str] = []
    workspace: str | None = None


@app.post("/api/git/stage")
def git_stage(body: StageBody):
    import subprocess as _sp

    if not body.paths:
        raise HTTPException(400, "no paths given")
    try:
        p = _sp.run(["git", "add", "--", *body.paths], cwd=str(root(body.workspace)),
                    capture_output=True, text=True, timeout=60, **NO_WINDOW)
    except Exception as e:
        raise HTTPException(500, str(e)[:300])
    if p.returncode != 0:
        raise HTTPException(422, (p.stdout + p.stderr)[-800:])
    return {"ok": True}


@app.get("/api/browse")
def browse(path: str | None = None):
    """Server-side folder picker: list directories under path (default: home)."""
    base = Path(path).expanduser() if path else Path.home()
    try:
        base = base.resolve()
    except OSError:
        raise HTTPException(400, "unreadable path")
    if not base.is_dir():
        raise HTTPException(400, "not a directory")
    try:
        dirs = sorted([d for d in base.iterdir() if d.is_dir() and not d.name.startswith(".")],
                      key=lambda d: d.name.lower())[:300]
    except OSError as e:
        raise HTTPException(400, str(e)[:200])
    return {"path": str(base), "parent": str(base.parent),
            "dirs": [{"name": d.name, "path": str(d)} for d in dirs]}


@app.delete("/api/threads/{tid}")
def api_delete_thread(tid: str, workspace: str | None = None):
    from . import threads as _t

    if not _t.delete_thread(root(workspace), tid):
        raise HTTPException(404, "thread not found")
    from .agent import session as _s

    _s.delete(root(workspace), tid)
    return {"ok": True}


class ThreadTitleBody(BaseModel):
    title: str = ""
    folder: str | None = None
    workspace: str | None = None


@app.patch("/api/threads/{tid}")
def api_rename_thread(tid: str, body: ThreadTitleBody):
    from . import threads as _t

    try:
        return _t.rename_thread(root(body.workspace), tid, body.title, body.folder)
    except FileNotFoundError:
        raise HTTPException(404, "thread not found")


# ---- MCP dev tools ----

@app.get("/api/mcp/servers")
def api_mcp_list(workspace: str | None = None, format: str = "mtrini"):
    from . import mcp as _mcp

    servers = _mcp.load_servers(root(workspace))
    if format == "claude":
        return _mcp.to_claude_shape(servers)
    return {"servers": servers}


@app.post("/api/mcp/import")
def api_mcp_import(body: dict):
    from . import mcp as _mcp

    r = root(body.get("workspace"))
    if "config" not in body:
        raise HTTPException(400, "provide {config: {...}} — Claude shape, array, or single server")
    return _mcp.import_config(r, body["config"])


@app.post("/api/mcp/servers")
def api_mcp_add(body: dict):
    from . import mcp as _mcp

    r = root(body.get("workspace"))
    try:
        srv = _mcp.validate_server(body)
    except ValueError as e:
        raise HTTPException(400, str(e))
    servers = [s for s in _mcp.load_servers(r) if s.get("name") != srv["name"]]
    servers.append(srv)
    _mcp.save_servers(r, servers)
    return srv


@app.patch("/api/mcp/servers/{name}")
def api_mcp_toggle(name: str, body: dict):
    from . import mcp as _mcp

    r = root(body.get("workspace"))
    servers = _mcp.load_servers(r)
    found = False
    for s in servers:
        if s.get("name") == name:
            s["enabled"] = bool(body.get("enabled", True))
            found = True
    if not found:
        raise HTTPException(404, "server not found")
    _mcp.save_servers(r, servers)
    return {"ok": True}


@app.delete("/api/mcp/servers/{name}")
def api_mcp_delete(name: str, workspace: str | None = None):
    from . import mcp as _mcp

    r = root(workspace)
    servers = [s for s in _mcp.load_servers(r) if s.get("name") != name]
    _mcp.save_servers(r, servers)
    return {"ok": True}


@app.get("/api/mcp/servers/{name}/tools")
async def api_mcp_tools(name: str, workspace: str | None = None):
    from . import mcp as _mcp

    r = root(workspace)
    srv = next((s for s in _mcp.load_servers(r) if s.get("name") == name), None)
    if srv is None:
        raise HTTPException(404, "server not found")
    _name, entries, error = await _mcp._server_tools(r, srv)
    return {"tools": entries, "error": error or None}


class MCPCallBody(BaseModel):
    server: str
    tool: str
    args: dict[str, Any] = {}
    workspace: str | None = None


@app.post("/api/mcp/call")
async def api_mcp_call(body: MCPCallBody):
    from . import mcp as _mcp

    try:
        return {"ok": True, "output": await _mcp.call_tool(root(body.workspace), body.server, body.tool, body.args)}
    except Exception as e:
        raise HTTPException(502, str(e)[:800])


# ---- Mtrini Images ----

@app.get("/api/images/support")
def api_images_support():
    from . import images as _img

    return {"support": _img.IMAGE_SUPPORT}


class ImageGenBody(BaseModel):
    provider: str
    model: str
    prompt: str
    size: str = "1024x1024"
    workspace: str | None = None


@app.post("/api/images/generate")
async def api_images_generate(body: ImageGenBody):
    from . import images as _img

    try:
        return await _img.generate(root(body.workspace), body.provider, body.model, body.prompt, body.size)
    except Exception as e:
        raise HTTPException(502, str(e)[:800])


@app.get("/api/images")
def api_images_list(workspace: str | None = None):
    from . import images as _img

    return {"images": _img.list_images(root(workspace))}


@app.delete("/api/images/{img_id}")
def api_images_delete(img_id: str, workspace: str | None = None):
    from . import images as _img

    return {"ok": _img.delete_image(root(workspace), img_id)}


@app.get("/api/images/{img_id}/file")
def api_images_file(img_id: str, workspace: str | None = None):
    from fastapi.responses import FileResponse

    from . import images as _img

    try:
        return FileResponse(str(_img.image_path(root(workspace), img_id)), media_type="image/png")
    except FileNotFoundError:
        raise HTTPException(404, "image not found")


# ---- desktop UI: mounted LAST so the catch-all never shadows /api ----
if _DIST is not None:  # serve the built frontend from the same origin (desktop exe)
    from fastapi.staticfiles import StaticFiles

    app.mount("/", StaticFiles(directory=str(_DIST), html=True), name="ui")
