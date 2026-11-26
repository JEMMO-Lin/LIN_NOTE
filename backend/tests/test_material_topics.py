import asyncio
import pytest
from app.core.database import async_session_factory
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from test_api_workflows import create_kb, register_and_login
from test_topics import add_topic, tree


@pytest.mark.parametrize("path,extra", [
    ("text", {"text": "有效正文"}), ("url", {"url": "https://example.com/article"}),
    ("browser-capture", {"url": "https://example.com/article", "text": "浏览器材料正文"}),
])
def test_every_json_import_requires_nonblank_title(client, path, extra):
    headers = register_and_login(client, "required-title")
    kb = create_kb(client, headers)
    for title in [None, "   "]:
        payload = {"kb_id": kb["id"], **extra}
        if title is not None:
            payload["title"] = title
        response = client.post(f"/api/v1/contents/{path}", headers=headers, json=payload)
        assert response.status_code == 422, response.text
    assert client.get(f"/api/v1/contents?kb_id={kb['id']}", headers=headers).json()["total"] == 0


def test_image_rejects_blank_title_before_ocr(client, monkeypatch):
    headers = register_and_login(client, "image-title")
    kb = create_kb(client, headers)
    async def never_parse(*args, **kwargs):
        raise AssertionError("OCR must not run for an invalid title")
    monkeypatch.setattr("app.services.content_service.ContentService.import_from_image", never_parse)
    response = client.post(f"/api/v1/contents/image?kb_id={kb['id']}", headers=headers,
                           data={"title": "   "}, files={"file": ("test.png", b"not-an-image", "image/png")})
    assert response.status_code == 422


def test_materials_accumulate_and_default_position_does_not_move_manual_knowledge(client):
    headers = register_and_login(client, "material-topic")
    kb = create_kb(client, headers)
    first = add_topic(client, headers, kb["id"], "平面设计", 0)
    second = add_topic(client, headers, kb["id"], "绘画应用", 1)
    material_ids = []
    for index in range(2):
        response = client.post("/api/v1/contents/text", headers=headers, json={
            "kb_id": kb["id"], "title": f"独立材料 {index}", "text": f"独立来源原文 {index}",
            "collection_topic_id": first["id"],
        })
        assert response.status_code == 200, response.text
        material_ids.append(response.json()["data"]["id"])
    detail = client.get(f"/api/v1/organization/topics/{first['id']}", headers=headers).json()["data"]
    assert {item["id"] for item in detail["materials"]} == set(material_ids)
    assert client.get(f"/api/v1/contents?kb_id={kb['id']}&topic_id={first['id']}", headers=headers).json()["total"] == 2
    async def seed_point():
        async with async_session_factory() as db:
            item = await db.get(ContentItem, material_ids[0])
            item.status, item.distilled_text = "processed", "设计知识"
            point = KnowledgePoint(kb_id=kb["id"], content_id=item.id, title="互补色", content="相对色相搭配。")
            db.add(point)
            await db.commit()
            return str(point.id)
    point_id = asyncio.run(seed_point())
    version = tree(client, headers, kb["id"])["version"]
    assert client.post(f"/api/v1/organization/points/{point_id}/placement", headers=headers,
                       json={"topic_id": first["id"], "expected_version": version}).status_code == 200
    response = client.patch(f"/api/v1/contents/{material_ids[0]}", headers=headers,
                            json={"collection_topic_id": second["id"], "expected_tree_version": version + 1})
    assert response.status_code == 200, response.text
    placement = tree(client, headers, kb["id"])["placements"][0]
    assert placement["topic_id"] == first["id"] and placement["origin"] == "manual"
    assert client.get(f"/api/v1/contents/{material_ids[0]}", headers=headers).json()["data"]["original_text"] == "独立来源原文 0"
    another = create_kb(client, headers, "库外范围")
    outside = add_topic(client, headers, another["id"], "库外主题", 0)
    response = client.post(f"/api/v1/organization/points/{point_id}/placement", headers=headers,
                           json={"topic_id": outside["id"], "expected_version": version + 2})
    assert response.status_code == 422
