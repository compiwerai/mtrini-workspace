"""Sign in to a connector instead of pasting a token: OAuth 2.1, the way the MCP spec describes it.

1. Ask the server; a 401 names its protected-resource metadata, which names the authorization server.
2. Register Mtrini Bots with that server (dynamic client registration), as a public client: no secret.
3. Open the sign-in page in your browser, with PKCE. You approve on the service's own page.
4. The service sends you back to this app on this computer with a code; it is swapped for tokens,
   which go to the keychain. Refresh tokens keep it signed in.
"""
from __future__ import annotations

import base64
import hashlib
import re
import secrets
import time
from collections.abc import Callable
from typing import Any
from urllib.parse import urlencode, urlsplit

import httpx

CLIENT_NAME = "Mtrini Bots"
PENDING_TTL = 600  # seconds to finish signing in


class OAuthError(Exception):
    pass


def client() -> httpx.Client:  # tests swap this for one with a mock transport
    return httpx.Client(timeout=15.0, follow_redirects=True, headers={"User-Agent": "MtriniBots/1"})


Client = Callable[[], httpx.Client]


def _origin(url: str) -> str:
    u = urlsplit(url)
    return f"{u.scheme}://{u.netloc}"


def _well_known(base: str, name: str) -> list[str]:
    """RFC 8414 / 9728: the path goes after the well-known part; then the plain one."""
    path = urlsplit(base).path.rstrip("/")
    root = f"{_origin(base)}/.well-known/{name}"
    return [f"{root}{path}", root] if path else [root]


def _json(c: httpx.Client, url: str) -> dict[str, Any] | None:
    try:
        r = c.get(url, headers={"Accept": "application/json"})
        if r.status_code == 200:
            data = r.json()
            return data if isinstance(data, dict) else None
    except (httpx.HTTPError, ValueError):
        pass
    return None


def discover(url: str, make: Client | None = None) -> dict[str, Any] | None:
    """How to sign in to this MCP server, or None when it does not ask for sign-in."""
    with (make or client)() as c:
        try:
            r = c.post(url, json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
                "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "mtrini", "version": "1"}}},
                headers={"Accept": "application/json, text/event-stream"})
        except httpx.HTTPError as e:
            raise OAuthError(f"Could not reach {_origin(url)}: {type(e).__name__}") from None
        if r.status_code != 401:
            return None
        head = r.headers.get("www-authenticate", "")
        meta = re.search(r'resource_metadata="([^"]+)"', head)
        scope = re.search(r'scope="([^"]*)"', head)
        prm = _json(c, meta.group(1)) if meta else None
        if not prm:
            for u in _well_known(url, "oauth-protected-resource"):
                if prm := _json(c, u):
                    break
        issuer = ((prm or {}).get("authorization_servers") or [_origin(url)])[0]
        asm = None
        for u in [*_well_known(issuer, "oauth-authorization-server"), *_well_known(issuer, "openid-configuration")]:
            if (asm := _json(c, u)) and asm.get("authorization_endpoint"):
                break
            asm = None
        if not asm:
            raise OAuthError(f"{_origin(url)} asks for sign-in but does not say where.")
        scopes = scope.group(1) if scope else " ".join((prm or {}).get("scopes_supported") or [])
        return {"resource": (prm or {}).get("resource") or url, "authorize": asm["authorization_endpoint"],
                "token": asm.get("token_endpoint", ""), "register": asm.get("registration_endpoint", ""), "scope": scopes}


def register(info: dict[str, Any], redirect: str, make: Client | None = None) -> dict[str, str]:
    if not info.get("register"):
        raise OAuthError("This service only lets apps it already knows sign in, so Mtrini Bots can't connect to it on its own.")
    with (make or client)() as c:
        try:
            r = c.post(info["register"], json={
                "client_name": CLIENT_NAME, "redirect_uris": [redirect], "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"], "token_endpoint_auth_method": "none"})
            data = r.json()
        except (httpx.HTTPError, ValueError):
            raise OAuthError("The service did not let Mtrini Bots register.") from None
    if r.status_code >= 400 or not data.get("client_id"):
        raise OAuthError(f"The service did not let Mtrini Bots register: {str(data.get('error_description') or data.get('error') or r.status_code)[:200]}")
    return {"client_id": str(data["client_id"]), "client_secret": str(data.get("client_secret") or "")}


def pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


def authorize_url(info: dict[str, Any], client_id: str, redirect: str, state: str, challenge: str) -> str:
    q = {"response_type": "code", "client_id": client_id, "redirect_uri": redirect, "state": state,
         "code_challenge": challenge, "code_challenge_method": "S256", "resource": info["resource"]}
    if info.get("scope"):
        q["scope"] = info["scope"]
    sep = "&" if "?" in info["authorize"] else "?"
    return f"{info['authorize']}{sep}{urlencode(q)}"


def _tokens(r: httpx.Response, old_refresh: str = "") -> dict[str, Any]:
    try:
        data = r.json()
    except ValueError:
        data = {}
    if r.status_code >= 400 or not data.get("access_token"):
        raise OAuthError(f"Sign-in was not accepted: {str(data.get('error_description') or data.get('error') or r.status_code)[:200]}")
    expires = data.get("expires_in")
    return {"access": str(data["access_token"]), "refresh": str(data.get("refresh_token") or old_refresh),
            "expires": time.time() + float(expires) if isinstance(expires, (int, float)) else 0}


def exchange(info: dict[str, Any], app: dict[str, str], code: str, verifier: str, redirect: str,
             make: Client | None = None) -> dict[str, Any]:
    form = {"grant_type": "authorization_code", "code": code, "redirect_uri": redirect, "client_id": app["client_id"],
            "code_verifier": verifier, "resource": info["resource"]}
    if app.get("client_secret"):
        form["client_secret"] = app["client_secret"]
    with (make or client)() as c:
        try:
            return _tokens(c.post(info["token"], data=form, headers={"Accept": "application/json"}))
        except httpx.HTTPError as e:
            raise OAuthError(f"Could not finish signing in: {type(e).__name__}") from None


def refresh(info: dict[str, Any], app: dict[str, str], tokens: dict[str, Any], make: Client | None = None) -> dict[str, Any]:
    form = {"grant_type": "refresh_token", "refresh_token": tokens["refresh"], "client_id": app["client_id"],
            "resource": info["resource"]}
    if app.get("client_secret"):
        form["client_secret"] = app["client_secret"]
    with (make or client)() as c:
        try:
            return _tokens(c.post(info["token"], data=form, headers={"Accept": "application/json"}), tokens["refresh"])
        except httpx.HTTPError as e:
            raise OAuthError(f"Could not stay signed in: {type(e).__name__}") from None
