"""Agents: Hermes and your own agents as bots' brains, and Mtrini Bots as an MCP server for Claude Code."""
import asyncio
import sys

import pytest

from mtrini import bots
from mtrini.agent import external
from mtrini.bots import agents
from mtrini.providers import agent_cli

ECHO = 'import sys\nprint("Echo agent says: " + sys.stdin.read().strip().splitlines()[-1])\n'


@pytest.fixture(autouse=True)
def _fresh():
    agents.register()
    yield
    for k in [k for k in agent_cli.CLIS if k.startswith("agent-")]:
        agent_cli.CLIS.pop(k, None)


def test_hermes_is_an_agent_with_its_own_headless_command():
    assert "hermes" in agent_cli.CLIS
    cmd = agent_cli.command("hermes", "hermes", "anthropic/claude-sonnet", "ask", "s1")
    assert cmd == ["hermes", "chat", "--oneshot", "--query-file", "-", "--format", "stream-json", "--model", "anthropic/claude-sonnet", "--resume", "s1"]
    events = [agents.parse_hermes(e) for e in [
        {"type": "system", "session_id": "abc"}, {"type": "text", "text": "Hi"},
        {"type": "tool_use", "id": "t1", "name": "web_search", "input": {"q": "x"}},
        {"type": "tool_result", "tool_use_id": "t1", "content": "found"}, {"type": "result", "exit_code": 0, "result": "Done"}]]
    assert events[0][1] == "abc"
    assert [e[0][0]["type"] for e in events] == ["status", "assistant_delta", "tool_start", "tool_result", "final"]
    assert agents.parse_hermes({"type": "result", "exit_code": 1, "error": "no model"})[0][0]["type"] == "error"


def test_any_program_can_be_an_agent(tmp_path, monkeypatch):
    import shutil
    monkeypatch.setattr(agent_cli, "_search", shutil.which)  # this test runs a real program
    script = tmp_path / "echo_agent.py"
    script.write_text(ECHO, encoding="utf-8")
    with pytest.raises(bots.BotError, match="not on this computer"):
        agents.add({"label": "Ghost", "command": "no-such-program-xyz"})
    a = agents.add({"label": "Echo", "command": sys.executable, "args": [str(script)]})
    assert a["id"] == "agent-echo" and "agent-echo" in agent_cli.CLIS
    assert any(x["id"] == "agent-echo" and x["custom"] for x in agents.listing()["agents"])
    root = tmp_path / "work"
    root.mkdir()

    async def go():
        return [ev async for ev in external.run_external(root, "agent-echo", "default", "hello there")]
    done = asyncio.run(go())[-1]
    assert done.get("type") == "done", done
    assert done["type"] == "done" and done["content"] == "Echo agent says: hello there"
    agents.remove("agent-echo")
    assert "agent-echo" not in agent_cli.CLIS


def test_mcp_server_lets_claude_code_ask_a_bot(monkeypatch):
    from fastapi.testclient import TestClient

    from mtrini.bots import runner
    from mtrini.bots.app import app
    b = bots.create("Scout", "Researcher", "")

    def fake_turn(bid, text, source="chat", routine=None, shown=""):
        async def turn():
            assert source == "mcp"
            bots.say(bid, "user", text)
            bots.say(bid, "assistant", f"Here you go: {text.upper()}")
        return asyncio.get_running_loop().create_task(turn())
    monkeypatch.setattr(runner, "start_turn", fake_turn)
    c = TestClient(app)
    rpc = lambda method, params=None, i=1: c.post("/api/bots/mcp", json={"jsonrpc": "2.0", "id": i, "method": method, "params": params or {}}).json()  # noqa: E731
    assert rpc("initialize")["result"]["serverInfo"]["name"] == "mtrini-bots"
    assert c.post("/api/bots/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"}).status_code == 202
    assert [t["name"] for t in rpc("tools/list")["result"]["tools"]] == ["list_bots", "ask_bot"]
    assert "Scout" in rpc("tools/call", {"name": "list_bots", "arguments": {}})["result"]["content"][0]["text"]
    got = rpc("tools/call", {"name": "ask_bot", "arguments": {"bot": "scout", "message": "find news"}})["result"]
    assert got["content"][0]["text"] == "Here you go: FIND NEWS" and not got.get("isError")
    bad = rpc("tools/call", {"name": "ask_bot", "arguments": {"bot": "nobody", "message": "x"}})["result"]
    assert bad["isError"] is True
    listed = c.get("/api/bots/agents").json()
    assert listed["mcpUrl"].endswith("/api/bots/mcp") and any(a["id"] == "hermes" for a in listed["agents"])
    assert b.id


def test_logosynth_is_a_main_provider_with_a_free_key_in_one_click(monkeypatch):
    import httpx
    from fastapi.testclient import TestClient

    from mtrini.bots import logosynth
    from mtrini.bots.app import app
    monkeypatch.setitem(sys.modules, "keyring", None)
    logosynth.register()
    c = TestClient(app)
    ids = [p["id"] for p in c.get("/api/providers").json()["providers"]]
    assert ids[0] == "logosynth"
    with pytest.raises(bots.BotError, match="lsai-"):
        logosynth.save_key("sk-wrong")
    seen = []

    def handle(req):
        seen.append(req)
        return httpx.Response(200, json={"key": "lsai-abc", "manage_token": "cmt_x"})
    got = logosynth.get_free_key(httpx.Client(transport=httpx.MockTransport(handle)))
    assert got["connected"] is True and logosynth.key() == "lsai-abc"
    assert str(seen[0].url) == "https://logosynth.compiwer.ai/api/keys"
    p = logosynth._build(bots.home(), {})
    assert p.base_url == "https://logosynth.compiwer.ai/v1" and p.api_key == "lsai-abc"


def test_claude_code_lists_full_model_ids():
    ids = [m[0] for m in agent_cli.CLIS["claude-code"].models]
    assert ids[0] == "default" and "claude-opus-5-5" in ids and "opus" in ids
