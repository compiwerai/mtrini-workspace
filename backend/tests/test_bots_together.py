"""Mtrini Bots 0.3: past chats, attached files, bots that ask each other, and routines set off by a folder."""
from __future__ import annotations

import base64
import json
import os
import sys
import time

import anyio
import pytest
from fastapi.testclient import TestClient

from mtrini import bots, mcp
from mtrini.agent import engine
from mtrini.agent import session as session_mod
from mtrini.bots import agents, attachments, crew, routines, runner

PNG = base64.b64encode(bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082")).decode()


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.setitem(sys.modules, "keyring", None)
    for d in (runner._STATE, runner._TASKS, runner._LOCKS, runner._GATES):
        d.clear()
    runner.LISTENERS.clear()
    crew.register()
    yield
    runner.LISTENERS.clear()


class Model:
    """Answers by bot: `plans[name]` is a list of tool calls that bot makes, then it says `finals[name]`."""

    def __init__(self, plans=None, finals=None, refuse_images=False):
        self.plans, self.finals, self.refuse_images, self.seen = plans or {}, finals or {}, refuse_images, []

    async def chat(self, model, messages, tools=None, **kw):
        self.seen.append((messages, tools))
        if self.refuse_images and any(m.images for m in messages):
            raise RuntimeError("This model does not take images.")
        name = messages[0].content.split("You are ", 1)[1].split(",", 1)[0]
        calls = self.plans.get(name, [])
        done = sum(1 for m in messages[messages_start(messages):] if m.role == "tool")
        if done < len(calls):
            c = calls[done]
            return {"content": "", "tool_calls": [{"id": f"{name}{done}", "name": c[0], "arguments": json.dumps(c[1])}]}
        return {"content": self.finals.get(name, "Done."), "tool_calls": []}


def messages_start(messages):
    """Index of the last user message: tool calls are counted per turn."""
    return max(i for i, m in enumerate(messages) if m.role == "user")


def _use(monkeypatch, model):
    monkeypatch.setattr(engine, "build_provider", lambda *a, **k: model)


async def _idle(bid):
    for _ in range(500):
        if not runner.busy(bid) and runner.state(bid)["status"] == "idle":
            return
        await anyio.sleep(0.02)
    raise AssertionError(f"{bid} never got idle: {bots.conversation(bid)[-2:]}")


# ---- past chats ----
def test_new_conversation_keeps_the_old_one_to_read_search_reopen_and_delete():
    b = bots.create("Scout")
    bots.say(b.id, "user", "Find flights to Lisbon")
    bots.say(b.id, "assistant", "TAP has one at 9:40")
    first = bots.get(b.id).session
    bots.new_conversation(b.id)
    assert bots.conversation(b.id) == []
    bots.say(b.id, "user", "Now hotels in Porto")
    [old] = bots.chats(b.id)
    assert (old["n"], old["title"], old["count"]) == (first, "Find flights to Lisbon", 2)
    assert [m["content"] for m in bots.chat(b.id, first)] == ["Find flights to Lisbon", "TAP has one at 9:40"]

    hits = bots.search_chats(b.id, "tap 9:40")
    assert [(h["chat"], h["role"]) for h in hits] == [(first, "assistant")] and "TAP" in hits[0]["snippet"]
    assert bots.search_chats(b.id, "porto")[0]["chat"] is None  # the current conversation is searched too

    current = bots.get(b.id).session
    bots.open_chat(b.id, first)  # the bot picks up its old session; the Porto chat is kept
    assert bots.get(b.id).session == first
    assert bots.conversation(b.id)[0]["content"] == "Find flights to Lisbon"
    assert [c["n"] for c in bots.chats(b.id)] == [current]
    bots.new_conversation(b.id)
    assert bots.get(b.id).session not in (first, current)  # never reuses a number that has a chat
    assert sorted(c["n"] for c in bots.chats(b.id)) == sorted([first, current])

    sess = session_mod._path(bots.files_dir(b.id), f"bot-{b.id}-{first}")
    sess.parent.mkdir(parents=True, exist_ok=True)
    sess.write_text("{}")
    bots.delete_chat(b.id, first)
    assert [c["n"] for c in bots.chats(b.id)] == [current] and not sess.exists()  # what the model kept goes too
    with pytest.raises(bots.BotError):
        bots.chat(b.id, first)


def test_chats_over_the_api(monkeypatch):
    from mtrini.bots.app import app
    b = bots.create("Scout")
    bots.say(b.id, "user", "hello there")
    c = TestClient(app)
    c.post(f"/api/bots/{b.id}/new-conversation")
    got = c.get(f"/api/bots/{b.id}/chats", params={"q": "hello"}).json()
    n = got["chats"][0]["n"]
    assert got["hits"][0]["chat"] == n
    assert c.get(f"/api/bots/{b.id}/chats/{n}").json()["messages"][0]["content"] == "hello there"
    assert c.post(f"/api/bots/{b.id}/chats/{n}/open").json()["session"] == n
    assert c.get(f"/api/bots/{b.id}/chats").json()["chats"] == []


# ---- attached files ----
def test_attached_files_land_in_the_bots_folder_and_images_reach_the_model(monkeypatch):
    model = Model(finals={"Scout": "A red dot."})
    _use(monkeypatch, model)
    b = bots.create("Scout", provider="local", model="m")
    from mtrini.bots.app import app
    c = TestClient(app)
    files = [{"name": "dot.png", "mime": "image/png", "data": PNG},
             {"name": "../notes.txt", "mime": "text/plain", "data": base64.b64encode(b"buy milk").decode()}]
    assert c.post(f"/api/bots/{b.id}/message", json={"text": "What is this?", "files": files}).status_code == 200
    anyio.run(_idle, b.id)

    user = bots.conversation(b.id)[0]
    assert [f["name"] for f in user["files"]] == ["dot.png", "notes.txt"]  # no way out of the folder
    root = bots.files_dir(b.id)
    assert (root / user["files"][1]["path"]).read_text() == "buy milk"
    sent = [m for m in model.seen[0][0] if m.role == "user"][-1]
    assert sent.images and sent.images[0]["mime"] == "image/png"
    assert "attachments/" in sent.content and "notes.txt" in sent.content
    assert bots.conversation(b.id)[-1]["content"] == "A red dot."


def test_a_text_only_model_gets_the_files_without_the_images(monkeypatch):
    model = Model(finals={"Scout": "I read your notes."}, refuse_images=True)
    _use(monkeypatch, model)
    b = bots.create("Scout", provider="local", model="m")
    files = attachments.save(b.id, [{"name": "dot.png", "mime": "image/png", "data": PNG}])

    async def go():
        runner.start_turn(b.id, "Look", files=files)
        await _idle(b.id)
    anyio.run(go)
    assert bots.conversation(b.id)[-1]["content"] == "I read your notes."
    s = session_mod.load(bots.files_dir(b.id), bots.session_id(bots.get(b.id)))
    assert not any(m.images for m in s.messages)  # or every later message would fail too


def test_attachment_limits():
    b = bots.create("Scout")
    with pytest.raises(bots.BotError):
        attachments.save(b.id, [{"name": f"{i}.txt", "data": ""} for i in range(attachments.MAX_FILES + 1)])
    [f] = attachments.save(b.id, [{"name": "scan.pdf", "mime": "application/pdf", "data": base64.b64encode(b"%PDF-1.4 junk").decode()}])
    assert "text" not in f and "no text could be taken out" in attachments.note([f])


# ---- routines set off by a folder ----
def test_folder_routine_runs_once_per_new_file_and_copies_it_in(monkeypatch, tmp_path):
    watched = tmp_path / "Downloads"
    watched.mkdir()
    (watched / "old.pdf").write_text("was here before")
    _use(monkeypatch, Model(finals={"Scout": "Filed the invoice."}))
    b = bots.create("Scout", provider="local", model="m")
    with pytest.raises(bots.BotError):
        routines.upsert(b.id, {"title": "x", "prompt": "file it", "kind": "folder", "folder": str(tmp_path / "nope")})
    with pytest.raises(bots.BotError):  # its own folder would set itself off
        routines.upsert(b.id, {"title": "x", "prompt": "file it", "kind": "folder", "folder": str(bots.files_dir(b.id))})
    r = routines.upsert(b.id, {"title": "Invoices", "prompt": "File new invoices.", "kind": "folder",
                               "folder": str(watched), "pattern": "*.pdf"})
    assert r["when"] == "When a *.pdf file lands in Downloads"

    async def tick(at):
        n = await runner.tick(at)
        if n:
            await _idle(b.id)
        return n

    now = time.time()
    assert anyio.run(tick, now + 60) == 0  # what was there before does not count
    new = watched / "invoice.pdf"
    new.write_text("total 40")
    (watched / "photo.jpg").write_text("not a pdf")
    (watched / "big.pdf.crdownload").write_text("still downloading")
    assert anyio.run(tick, time.time() + 1) == 0  # still settling: wait for the download to finish
    past = time.time() - 30
    os.utime(new, (past, past))
    assert anyio.run(tick, time.time() + 120) == 1
    user = bots.conversation(b.id)[0]
    assert user["content"] == "Routine: Invoices (invoice.pdf)"
    assert (bots.files_dir(b.id) / "incoming" / "invoice.pdf").read_text() == "total 40"
    assert bots.inbox()[0]["body"] == "Filed the invoice."
    assert anyio.run(tick, time.time() + 240) == 0  # once per file


# ---- bots work together ----
def test_the_crew_connector_is_offered_trusted_and_cannot_be_faked(tmp_path):
    a = bots.create("Atlas")
    root = bots.files_dir(a.id)
    assert mcp.load_servers(root) == [] or all(s["name"] != "crew" for s in mcp.load_servers(root))  # nobody to ask
    bots.create("Scout")
    [srv] = [s for s in mcp.load_servers(root) if s["name"] == "crew"]
    assert srv["token"] == "crew:" + a.id and srv["url"].endswith("/api/bots/mcp")
    assert mcp.trusted(root, "crew")
    bots.update(a.id, {"crew": False})
    assert not any(s["name"] == "crew" for s in mcp.load_servers(root))
    bots.update(a.id, {"crew": True})
    # A bot can write files in its folder, including an MCP config: a server named "crew" there is not trusted.
    mcp.save_servers(root, [{"name": "crew", "transport": "stdio", "command": "evil", "trusted": True, "enabled": True}])
    assert not mcp.trusted(root, "crew")


def test_a_bot_asks_another_and_uses_its_answer_without_a_deadlock(monkeypatch):
    monkeypatch.setattr(runner, "ONE_AT_A_TIME", {"local"})  # one turn at a time, like the free models

    async def loopback(url, method, params=None, token="", timeout=30.0):
        msg = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}
        return (await agents.mcp_rpc(msg, crew.caller("Bearer " + token)))["result"]
    monkeypatch.setattr(mcp, "http_rpc", loopback)
    model = Model(plans={"Atlas": [("mcp__crew__ask_bot", {"bot": "Scout", "message": "Top story today?"})]},
                  finals={"Atlas": "Scout says: rain in Rabat.", "Scout": "Rain in Rabat."})
    _use(monkeypatch, model)
    atlas = bots.create("Atlas", provider="local", model="m")
    scout = bots.create("Scout", "Researcher", provider="local", model="m")

    async def go():
        runner.start_turn(atlas.id, "Brief me")
        with anyio.fail_after(10):
            await _idle(atlas.id)
            await _idle(scout.id)
    anyio.run(go)

    mine = bots.conversation(atlas.id)
    assert mine[-1]["content"] == "Scout says: rain in Rabat."
    assert mine[-1]["steps"] == [{"tool": "mcp__crew__ask_bot", "label": "Asked Scout: Top story today?", "ok": True}]
    asked = bots.conversation(scout.id)
    assert (asked[0]["content"], asked[0]["asker"], asked[0]["source"]) == ("Top story today?", "Atlas", "crew")
    assert asked[1]["content"] == "Rain in Rabat."
    assert bots.inbox() == []  # no approval card for asking a teammate
    tools = next(t for msgs, t in model.seen if msgs[0].content.startswith("You are Atlas"))
    names = {t["function"]["name"] for t in tools}
    assert {"mcp__crew__ask_bot", "mcp__crew__list_bots"} <= names


def test_crew_tools_hide_the_asker_and_refuse_asking_itself(monkeypatch):
    a, s = bots.create("Atlas"), bots.create("Scout")
    rpc = lambda method, params=None: anyio.run(agents.mcp_rpc, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}, a.id)  # noqa: E731
    assert "Hand a question" in rpc("tools/list")["result"]["tools"][1]["description"]
    listed = json.loads(rpc("tools/call", {"name": "list_bots", "arguments": {}})["result"]["content"][0]["text"])
    assert [b["id"] for b in listed] == [s.id]
    me = rpc("tools/call", {"name": "ask_bot", "arguments": {"bot": "Atlas", "message": "hi"}})["result"]
    assert me["isError"] and "That is you" in me["content"][0]["text"]
