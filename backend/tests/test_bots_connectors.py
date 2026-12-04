"""Connectors: real MCP servers for bots, with keys kept out of the bots' folders."""
import asyncio
import json
import sys
import textwrap

import pytest

from mtrini import bots, mcp
from mtrini.bots import connectors

# A whole MCP server in a few lines: one tool that echoes, and tells whether its key arrived.
SERVER = textwrap.dedent('''
    import json, os, sys
    for line in sys.stdin:
        msg = json.loads(line)
        if "id" not in msg:
            continue
        m = msg["method"]
        if m == "initialize":
            out = {"protocolVersion": "2024-11-05", "capabilities": {"tools": {}}, "serverInfo": {"name": "echo", "version": "1"}}
        elif m == "tools/list":
            out = {"tools": [{"name": "echo", "description": "Say it back", "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}}}]}
        elif m == "tools/call":
            out = {"content": [{"type": "text", "text": msg["params"]["arguments"]["text"] + " key=" + os.environ.get("ECHO_KEY", "none")}]}
        else:
            out = {}
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": out}) + "\\n")
        sys.stdout.flush()
''')


@pytest.fixture(autouse=True)
def _no_keychain(monkeypatch):
    monkeypatch.setitem(sys.modules, "keyring", None)  # secrets go to the temp user folder, never the real keychain
    mcp.SOURCES.clear()
    connectors.register()


@pytest.fixture
def echo(tmp_path):
    p = tmp_path / "echo_server.py"
    p.write_text(SERVER, encoding="utf-8")
    return str(p)


def test_a_connector_reaches_the_bots_it_is_on_for_with_its_key(echo):
    a = bots.create("Atlas", "Chief of staff", "")
    b = bots.create("Scout", "Researcher", "")
    c = connectors.add({"name": "echo", "command": sys.executable, "args": [echo], "secrets": {"ECHO_KEY": "s3cret"}, "bots": [a.id]})
    assert c["secrets"] == [{"key": "ECHO_KEY", "set": True}] and "s3cret" not in json.dumps(c)
    assert "s3cret" not in (bots.home() / "connectors.json").read_text(encoding="utf-8")  # the key is in the keychain
    assert [s["name"] for s in mcp.load_servers(bots.files_dir(a.id))] == ["echo"]
    assert mcp.load_servers(bots.files_dir(b.id)) == []  # not on for Scout
    assert not list(bots.files_dir(a.id).rglob("*.json"))  # nothing written where the bot could read it

    schemas, mapping = asyncio.run(mcp.agent_tools(bots.files_dir(a.id)))
    assert [s["function"]["name"] for s in schemas] == ["mcp__echo__echo"]
    out = asyncio.run(mcp.call_tool(bots.files_dir(a.id), "echo", "echo", {"text": "hi"}))
    assert out["content"] == ["hi key=s3cret"]

    connectors.update("echo", {"bots": "all"})
    assert [s["name"] for s in mcp.load_servers(bots.files_dir(b.id))] == ["echo"]
    connectors.update("echo", {"bot": b.id, "on": False})
    assert connectors.listing()["connectors"][0]["bots"] == [a.id]
    connectors.update("echo", {"bot": b.id, "on": True})
    assert connectors.listing()["connectors"][0]["bots"] == "all"
    connectors.update("echo", {"enabled": False})
    assert mcp.load_servers(bots.files_dir(a.id)) == []


def test_test_lists_tools_and_remove_forgets_the_key(echo):
    connectors.add({"name": "echo", "command": sys.executable, "args": [echo], "secrets": {"ECHO_KEY": "k"}})
    got = asyncio.run(connectors.test("echo"))
    assert got["error"] == "" and got["tools"][0]["name"] == "echo"
    connectors.remove("echo")
    assert connectors.listing()["connectors"] == []
    assert connectors._secret("echo", "ECHO_KEY") == ""


def _fake_service(seen):
    """A service that wants sign-in, like Notion's: 401, metadata, registration, tokens."""
    import httpx

    def handle(req: httpx.Request) -> httpx.Response:
        u = str(req.url)
        seen.append((req.method, u, req.content.decode() if req.content else ""))
        if u == "https://mcp.example.com/mcp" and req.method == "POST":
            return httpx.Response(401, headers={"WWW-Authenticate": 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp", scope="read"'})
        if u.endswith("/.well-known/oauth-protected-resource/mcp"):
            return httpx.Response(200, json={"resource": "https://mcp.example.com/mcp", "authorization_servers": ["https://auth.example.com"]})
        if u == "https://auth.example.com/.well-known/oauth-authorization-server":
            return httpx.Response(200, json={"authorization_endpoint": "https://auth.example.com/authorize",
                                             "token_endpoint": "https://auth.example.com/token", "registration_endpoint": "https://auth.example.com/register"})
        if u == "https://auth.example.com/register":
            return httpx.Response(201, json={"client_id": "cid-1"})
        if u == "https://auth.example.com/token":
            body = req.content.decode()
            if "grant_type=refresh_token" in body:
                return httpx.Response(200, json={"access_token": "at-2", "expires_in": 3600})
            return httpx.Response(200, json={"access_token": "at-1", "refresh_token": "rt-1", "expires_in": 1})
        return httpx.Response(404)
    return lambda: httpx.Client(transport=httpx.MockTransport(handle))


def test_sign_in_instead_of_a_token(monkeypatch):
    from urllib.parse import parse_qs, urlsplit

    from mtrini.bots import oauth
    seen = []
    monkeypatch.setattr(oauth, "client", _fake_service(seen))
    monkeypatch.setattr(connectors, "CATALOG", [{"key": "ex", "name": "ex", "title": "Example", "auth": "oauth",
                                                 "transport": "http", "url": "https://mcp.example.com/mcp"}])
    c = connectors.add({"preset": "ex"})
    assert c["auth"] == "oauth" and c["signedIn"] is False and "token" not in [s["key"] for s in c["secrets"]]
    redirect = "http://127.0.0.1:8789/api/bots/connectors/callback"
    url = connectors.sign_in("ex", redirect)["url"]
    q = parse_qs(urlsplit(url).query)
    assert url.startswith("https://auth.example.com/authorize?") and q["client_id"] == ["cid-1"] and q["redirect_uri"] == [redirect]
    assert q["code_challenge_method"] == ["S256"] and q["resource"] == ["https://mcp.example.com/mcp"] and q["scope"] == ["read"]
    with pytest.raises(bots.BotError, match="old"):
        connectors.finish_sign_in("not-a-state", "x")
    done = connectors.finish_sign_in(q["state"][0], "the-code")
    assert done["signedIn"] is True
    sent = next(b for m, u, b in seen if u.endswith("/token"))
    assert "code_verifier=" in sent and "code=the-code" in sent
    assert "at-1" not in (bots.home() / "connectors.json").read_text(encoding="utf-8")  # tokens live in the keychain
    # the token ran out: it is refreshed before the bot uses the connector
    assert connectors.for_bot("anyone")[0]["token"] == "at-2"
    connectors.sign_out("ex")
    assert connectors.listing()["connectors"][0]["signedIn"] is False


def test_a_service_that_does_not_let_apps_register_says_so(monkeypatch):
    import httpx

    from mtrini.bots import oauth

    def handle(req):
        if req.method == "POST":
            return httpx.Response(401, headers={"WWW-Authenticate": "Bearer"})
        if str(req.url) == "https://closed.example.com/.well-known/oauth-authorization-server":
            return httpx.Response(200, json={"authorization_endpoint": "https://closed.example.com/a", "token_endpoint": "https://closed.example.com/t"})
        return httpx.Response(404)
    monkeypatch.setattr(oauth, "client", lambda: httpx.Client(transport=httpx.MockTransport(handle)))
    connectors.add({"name": "closed", "transport": "http", "url": "https://closed.example.com/mcp"})
    with pytest.raises(bots.BotError, match="only lets apps it already knows"):
        connectors.sign_in("closed", "http://127.0.0.1/cb")


def test_catalog_has_no_token_boxes(tmp_path):
    for p in connectors.catalog():
        assert not p.get("token") and not p.get("secrets"), p["key"]
        assert p.get("auth") in ("oauth", "gh") or p["transport"] == "stdio"
    with pytest.raises(bots.BotError, match="folder"):
        connectors.add({"preset": "filesystem", "folder": str(tmp_path / "nope")})


def test_import_a_claude_desktop_config_keeps_env_as_secrets(echo):
    cfg = {"mcpServers": {"echo": {"command": sys.executable, "args": [echo], "env": {"ECHO_KEY": "pasted"}}, "bad": {"args": []}}}
    got = connectors.import_json(json.dumps(cfg))
    assert [c["name"] for c in got["added"]] == ["echo"] and got["errors"]
    assert "pasted" not in (bots.home() / "connectors.json").read_text(encoding="utf-8")
    with pytest.raises(bots.BotError, match="not JSON"):
        connectors.import_json("{nope")


def test_api(echo):
    from fastapi.testclient import TestClient

    from mtrini.bots.app import app
    c = TestClient(app)
    assert c.get("/api/bots/connectors").json()["connectors"] == []
    r = c.post("/api/bots/connectors", json={"name": "echo", "command": sys.executable, "args": [echo]})
    assert r.status_code == 200 and r.json()["name"] == "echo"
    assert c.post("/api/bots/connectors/echo/test").json()["tools"][0]["name"] == "echo"
    assert c.patch("/api/bots/connectors/echo", json={"enabled": False}).json()["enabled"] is False
    assert c.post("/api/bots/connectors", json={"name": "Bad Name!", "command": "x"}).status_code == 400
    assert c.delete("/api/bots/connectors/echo").json() == {"ok": True}
