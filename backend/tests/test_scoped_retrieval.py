import asyncio
from types import SimpleNamespace

from app.core.config import settings
from app.core.database import async_session_factory
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from test_api_workflows import create_kb, register_and_login
from test_topics import add_topic


def test_node_subtrees_deduplicate_and_wiki_never_crosses_scopes(client, monkeypatch):
    headers = register_and_login(client, "scoped-rag")
    kb = create_kb(client, headers)
    colors = add_topic(client, headers, kb["id"], "配色", 0)
    cooking = add_topic(client, headers, kb["id"], "烹饪", 1)
    child = add_topic(client, headers, kb["id"], "互补色", 2, colors["id"])
    async def seed():
        async with async_session_factory() as db:
            result = []
            for title in ["色彩解释", "火候解释"]:
                content = ContentItem(kb_id=kb["id"], title=title, original_text=title,
                                      distilled_text=title, source_type="text", status="processed")
                db.add(content)
                await db.flush()
                point = KnowledgePoint(kb_id=kb["id"], content_id=content.id, title=title, content=title + "的知识正文")
                db.add(point)
                await db.flush()
                result.append(str(point.id))
            await db.commit()
            return result
    points = asyncio.run(seed())
    version = 3
    for point_id, node_id, primary in [(points[0], colors["id"], True), (points[0], child["id"], False), (points[1], cooking["id"], True)]:
        response = client.post(f"/api/v1/organization/points/{point_id}/placement", headers=headers,
                              json={"topic_id": node_id, "is_primary": primary, "expected_version": version})
        assert response.status_code == 200, response.text
        version += 1
    class Model:
        async def embed(self, text):
            raise NotImplementedError("test database fallback")
        async def complete(self, prompt, **kwargs):
            return SimpleNamespace(content="根据范围回答：" + prompt)
    monkeypatch.setattr("app.api.v1.knowledge_points.get_user_llm_router", scoped_router(Model()))
    monkeypatch.setattr(settings, "llm_wiki_publish_threshold", 1)
    def ask(node_id):
        response = client.post("/api/v1/points/ask", headers=headers,
                               json={"question": "解释", "kb_id": kb["id"], "topic_id": node_id})
        assert response.status_code == 200, response.text
        return response.json()["data"]
    first = ask(colors["id"])
    assert [source["point_id"] for source in first["sources"]] == [points[0]]
    assert ask(colors["id"])["wiki_hit"] is True
    second = ask(cooking["id"])
    assert second["wiki_hit"] is False
    assert [source["point_id"] for source in second["sources"]] == [points[1]]
    response = client.patch(f"/api/v1/points/{points[0]}", headers=headers, json={"content": "更新后的色彩解释", "expected_version": 0})
    assert response.status_code == 200, response.text
    assert ask(colors["id"])["wiki_hit"] is False


def test_global_search_authorizes_candidates_before_top_k(client):
    outsider = register_and_login(client, "retrieval-outsider")
    wrong_kb = create_kb(client, outsider)
    owner = register_and_login(client, "retrieval-owner")
    own_kb = create_kb(client, owner)
    async def seed():
        async with async_session_factory() as db:
            for kb_id, count in [(wrong_kb["id"], 20), (own_kb["id"], 1)]:
                for index in range(count):
                    item = ContentItem(kb_id=kb_id, title="检索命中", original_text="证据", distilled_text="知识", source_type="text", status="processed")
                    db.add(item)
                    await db.flush()
                    db.add(KnowledgePoint(kb_id=kb_id, content_id=item.id, title="检索命中", content="有效知识"))
            await db.commit()
    asyncio.run(seed())
    response = client.post("/api/v1/search", headers=owner, json={"query": "检索命中", "mode": "keyword", "top_k": 1})
    assert response.status_code == 200, response.text
    assert len(response.json()["data"]) == 1
    assert response.json()["data"][0]["kb_id"] == own_kb["id"]


def scoped_router(model):
    async def resolve(*args, **kwargs):
        return model
    return resolve
