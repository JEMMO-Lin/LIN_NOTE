import asyncio

from app.core.database import async_session_factory
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from test_api_workflows import create_kb, register_and_login


def add_topic(client, headers, kb_id, name, version, parent_id=None):
    response = client.post(f"/api/v1/organization/kb/{kb_id}/topics", headers=headers, json={
        "name": name, "expected_version": version, "parent_id": parent_id,
    })
    assert response.status_code == 200, response.text
    return response.json()["data"]


def tree(client, headers, kb_id):
    response = client.get(f"/api/v1/organization/kb/{kb_id}/tree", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def test_topics_persist_reads_are_side_effect_free_and_versions_conflict(client):
    headers = register_and_login(client, "topics")
    kb = create_kb(client, headers)
    assert tree(client, headers, kb["id"]) == {"version": 0, "nodes": [], "placements": []}
    root = add_topic(client, headers, kb["id"], "绘画", 0)
    child = add_topic(client, headers, kb["id"], "配色", 1, root["id"])
    first = tree(client, headers, kb["id"])
    assert tree(client, headers, kb["id"]) == first
    assert first["version"] == 2
    assert {node["id"] for node in first["nodes"]} == {root["id"], child["id"]}
    assert all(node["protected"] for node in first["nodes"])
    stale = client.patch(f"/api/v1/organization/topics/{root['id']}", headers=headers, json={"name": "新名", "expected_version": 1})
    assert stale.status_code == 409
    cycle = client.patch(f"/api/v1/organization/topics/{root['id']}", headers=headers, json={"parent_id": child["id"], "expected_version": 2})
    assert cycle.status_code == 422
    assert tree(client, headers, kb["id"])["version"] == 2


def test_topic_parent_and_changes_require_ownership(client):
    headers = register_and_login(client, "topic-owner")
    kb = create_kb(client, headers)
    root = add_topic(client, headers, kb["id"], "章节", 0)
    another = create_kb(client, headers, "其他库")
    response = client.post(f"/api/v1/organization/kb/{another['id']}/topics", headers=headers,
                           json={"name": "错误父节点", "parent_id": root["id"], "expected_version": 0})
    assert response.status_code == 422
    stranger = register_and_login(client, "topic-outsider")
    assert client.get(f"/api/v1/organization/kb/{kb['id']}/tree", headers=stranger).status_code == 403
    assert client.delete(f"/api/v1/organization/topics/{root['id']}?expected_version=1", headers=stranger).status_code == 403


def test_deleting_topic_reparents_children_and_preserves_knowledge(client):
    headers = register_and_login(client, "topic-delete")
    kb = create_kb(client, headers)
    root = add_topic(client, headers, kb["id"], "绘画", 0)
    child = add_topic(client, headers, kb["id"], "配色", 1, root["id"])
    leaf = add_topic(client, headers, kb["id"], "互补色", 2, child["id"])

    async def seed():
        async with async_session_factory() as db:
            content = ContentItem(kb_id=kb["id"], title="材料", original_text="原文保留", source_type="text", status="processed", collection_topic_id=child["id"])
            db.add(content)
            await db.flush()
            point = KnowledgePoint(kb_id=kb["id"], content_id=content.id, title="互补色", content="相对色相搭配")
            db.add(point)
            await db.commit()
            return str(content.id), str(point.id)

    content_id, point_id = asyncio.run(seed())
    placed = client.post(f"/api/v1/organization/points/{point_id}/placement", headers=headers,
                         json={"topic_id": child["id"], "expected_version": 3})
    assert placed.status_code == 200, placed.text
    impact = client.get(f"/api/v1/organization/topics/{child['id']}/impact", headers=headers).json()["data"]
    assert impact["point_ids"] == [point_id]
    assert impact["content_ids"] == [content_id]
    response = client.delete(f"/api/v1/organization/topics/{child['id']}?expected_version=4", headers=headers)
    assert response.status_code == 200, response.text
    result = tree(client, headers, kb["id"])
    assert next(node for node in result["nodes"] if node["id"] == leaf["id"])["parent_id"] == root["id"]
    assert result["placements"][0]["topic_id"] == root["id"]
    assert client.get(f"/api/v1/contents/{content_id}", headers=headers).json()["data"]["original_text"] == "原文保留"
    assert client.get(f"/api/v1/points/{point_id}", headers=headers).status_code == 200
