"""Skills for bots (starters, GitHub, your own, per bot) and community connectors from the MCP Registry."""
import httpx
import pytest

from mtrini import bots
from mtrini.bots import connectors, skills

SKILL_MD = "---\nname: haiku\ndescription: >\n  Answer in a haiku,\n  always.\n---\n\nWrite 5-7-5. Nothing else.\n"


def _github(routes: dict[str, str]):
    def handler(req: httpx.Request) -> httpx.Response:
        for path, body in routes.items():
            if req.url.path == path:
                return httpx.Response(200, text=body) if not body.startswith("{") else httpx.Response(200, content=body)
        return httpx.Response(404)
    return lambda: httpx.Client(transport=httpx.MockTransport(handler), base_url="https://api.github.com")


@pytest.fixture(autouse=True)
def _no_cache():
    skills._CACHE.clear()


def test_starter_skill_reaches_only_the_bots_it_is_on_for():
    a, b = bots.create("Atlas", "", ""), bots.create("Scout", "", "")
    skills.add({"starter": "research"})
    skills.add({"name": "Tone", "description": "Write warmly", "body": "Be kind and brief."})
    names = {s["name"] for s in skills.listing()["skills"]}
    assert names == {"research", "tone"}
    skills.update("tone", {"bot": b.id, "on": False})
    assert [s["name"] for s in skills.for_bot(b.id)] == ["research"]
    note = skills.context(a.id, "please /tone this")
    assert "- research:" in note and "- tone:" in note and "Be kind and brief." in note  # called with /tone
    root = bots.files_dir(a.id)
    assert (root / ".mtrini" / "skills" / "tone" / "SKILL.md").exists()
    skills.update("tone", {"bot": a.id, "on": False})
    skills.context(a.id, "")
    assert not (root / ".mtrini" / "skills" / "tone").exists()  # switched off: taken back from the folder
    assert (root / ".mtrini" / "skills" / "research" / "SKILL.md").exists()


def test_skills_from_github_read_only_the_text(monkeypatch):
    monkeypatch.setattr(skills, "_client", _github({
        "/repos/acme/skills": '{"default_branch": "main"}',
        "/repos/acme/skills/git/trees/main": '{"tree": [{"path": "haiku/SKILL.md", "type": "blob"}, {"path": "haiku/run.sh", "type": "blob"},'
                                              ' {"path": "template/SKILL.md", "type": "blob"}]}',
        "/repos/acme/skills/contents/haiku/SKILL.md": SKILL_MD,
        "/repos/acme/skills/contents/template/SKILL.md": "---\nname: template-skill\n---\nx",
    }))
    found = skills.public(skills.find("github.com/acme/skills"))
    assert [s["name"] for s in found["skills"]] == ["haiku"]
    assert found["skills"][0]["description"] == "Answer in a haiku, always."  # YAML folded text, joined
    out = skills.install("github.com/acme/skills", ["haiku"])
    assert out["added"] == ["haiku"] and out["skills"][0]["source"] == "acme/skills"
    assert "5-7-5" in skills.read("haiku")["body"]


def test_community_connectors_come_from_the_registry_without_key_boxes():
    data = {"servers": [
        {"server": {"name": "ai.example/weather", "title": "Weather", "description": "Forecasts",
                    "remotes": [{"type": "streamable-http", "url": "https://weather.example/mcp"}]}},
        {"server": {"name": "io.example/needs-key", "remotes": [{"type": "streamable-http", "url": "https://k.example/mcp",
                                                                "headers": [{"name": "Authorization", "isRequired": True}]}]}},
        {"server": {"name": "io.github.someone/notes", "description": "Local notes",
                    "packages": [{"registryType": "npm", "identifier": "@someone/notes-mcp", "version": "1.2.0", "transport": {"type": "stdio"}}]}},
    ], "metadata": {"nextCursor": "abc"}}
    seen = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen.update(dict(req.url.params))
        return httpx.Response(200, json=data)
    out = connectors.community("weather", make=lambda: httpx.Client(transport=httpx.MockTransport(handler)))
    assert seen["search"] == "weather" and out["next"] == "abc"
    assert [(s["name"], s["transport"]) for s in out["servers"]] == [("weather", "http"), ("notes", "stdio")]
    assert out["servers"][1]["args"] == ["-y", "@someone/notes-mcp@1.2.0"]


def test_skills_api_routes():
    from fastapi.testclient import TestClient

    from mtrini.bots.app import app
    c = TestClient(app)
    r = c.get("/api/bots/skills").json()
    assert any(s["name"] == "daily-brief" for s in r["starters"]) and r["community"]
    assert c.post("/api/bots/skills", json={"starter": "daily-brief"}).json()["skills"][0]["name"] == "daily-brief"
    assert "notes" in c.get("/api/bots/skills/daily-brief").json()["body"]
    assert c.patch("/api/bots/skills/daily-brief", json={"enabled": False}).json()["skills"][0]["enabled"] is False
    assert c.delete("/api/bots/skills/daily-brief").json()["skills"] == []
    assert c.post("/api/bots/skills", json={"starter": "nope"}).status_code == 400
