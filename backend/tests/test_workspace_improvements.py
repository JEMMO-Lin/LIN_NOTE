import asyncio
import io
import json
from zipfile import ZipFile
from types import SimpleNamespace

from app.core.database import async_session_factory
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from app.services.ai_service import AIService
from app.services.point_reconciliation_service import PointReconciliationService
from app.infrastructure.llm.prompt_manager import get_prompt_manager
from test_api_workflows import create_kb, register_and_login
from test_topics import add_topic, tree


def material(kb_id):
    async def seed():
        async with async_session_factory() as db:
            item = ContentItem(kb_id=kb_id, title="绘画思维改善料理摆盘", source_type="text", status="processed", original_text="Original evidence", distilled_text="互补色搭配、食材熟度及摆盘色彩平衡。", summary="Saved summary")
            db.add(item)
            await db.commit()
            return str(item.id)
    return asyncio.run(seed())


def test_export_selected_libraries_ids_options_and_ownership(client):
    headers = register_and_login(client, "export-owner")
    kb = create_kb(client, headers)
    empty = create_kb(client, headers, "Empty")
    content_id = material(kb["id"])
    topic = add_topic(client, headers, kb["id"], "绘画", 0)
    options = {"kb_ids": [kb["id"], empty["id"]], "format": "markdown"}
    response = client.post("/api/v1/exports", headers=headers, json=options)
    assert response.status_code == 200, response.text
    with ZipFile(io.BytesIO(response.content)) as archive:
        data = json.loads(archive.read(f"{kb['id']}/knowledge.json"))
        assert data["schema_version"] and data["restorable_backup"] is False
        assert data["topics"][0]["id"] == topic["id"] and data["materials"][0]["id"] == content_id
        assert "original_text" not in data["materials"][0]
        assert "settings" not in data["library"] and "user_id" not in data["library"]
        assert "未归类" in archive.read(f"{kb['id']}/knowledge.md").decode()
        assert json.loads(archive.read(f"{empty['id']}/knowledge.json"))["materials"] == []
    options.update(include_original=True, include_history=True)
    response = client.post("/api/v1/exports", headers=headers, json=options)
    with ZipFile(io.BytesIO(response.content)) as archive:
        assert json.loads(archive.read(f"{kb['id']}/knowledge.json"))["materials"][0]["original_text"] == "Original evidence"
    other = register_and_login(client, "export-other")
    assert client.post("/api/v1/exports", headers=other, json=options).status_code == 403
    assert client.post("/api/v1/exports", headers=headers, json={"kb_ids": []}).status_code == 422


def test_preview_is_explicit_validated_and_never_saves_material(client, monkeypatch):
    headers = register_and_login(client, "preview-owner")
    kb = create_kb(client, headers)
    content_id = material(kb["id"])
    async def summarize(self, text, style, fields):
        assert "熟度" in text and fields[0]["name"] == "lesson"
        return {"lesson": "真实试用结果"}
    monkeypatch.setattr(AIService, "summarize", summarize)
    payload = {"name": "Preview", "fields": [{"name": "lesson", "label": "学习要点"}], "content_id": content_id}
    response = client.post("/api/v1/templates/preview", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    assert response.json()["data"]["result"]["lesson"] == "真实试用结果"
    assert response.json()["data"]["saved_to_material"] is False
    assert client.get(f"/api/v1/contents/{content_id}", headers=headers).json()["data"]["summary"] == "Saved summary"
    assert client.get("/api/v1/templates", headers=headers).json()["total"] == 0
    other = register_and_login(client, "preview-other")
    assert client.post("/api/v1/templates/preview", headers=other, json=payload).status_code == 403
    payload["fields"] *= 2
    assert client.post("/api/v1/templates/preview", headers=headers, json=payload).status_code == 422


def test_preview_failure_does_not_report_local_fallback_as_model_success(client, monkeypatch):
    headers = register_and_login(client, "preview-failure")
    assert client.post("/api/v1/user-models/selection", headers=headers, json={"config_id": "deployment"}).status_code == 200
    kb = create_kb(client, headers)
    content_id = material(kb["id"])
    class Broken:
        async def complete(self, *args, **kwargs):
            raise ConnectionError("private provider response")
    monkeypatch.setattr("app.infrastructure.llm.router.get_llm_router", lambda: Broken())
    response = client.post("/api/v1/templates/preview", headers=headers, json={"name": "Preview", "fields": [{"name": "summary", "label": "摘要"}], "content_id": content_id})
    assert response.status_code == 502 and "private provider" not in response.text
    assert client.get(f"/api/v1/contents/{content_id}", headers=headers).json()["data"]["summary"] == "Saved summary"


def test_fixed_multidomain_sample_retains_three_points_and_four_positions(client):
    headers = register_and_login(client, "multidomain")
    kb = create_kb(client, headers)
    content_id = material(kb["id"])
    sample = [
        {"title": "互补色搭配", "content": "选择色相环中相对的色相，调整主次比例避免视觉冲突。", "tags": ["配色", "色彩理论"]},
        {"title": "食材熟度控制", "content": "按食材厚度调整温度和时间，在达到目标熟度后停止加热。", "tags": ["烹饪", "火候"]},
        {"title": "摆盘中的色彩平衡", "content": "用少量对比色突出视觉中心，控制色彩面积比例，保持整体和谐。", "tags": ["摆盘", "配色", "视觉设计"]},
    ]
    class Model:
        async def complete(self, prompt, **kwargs):
            assert "title" in prompt and "content" in prompt
            return SimpleNamespace(content=json.dumps(sample, ensure_ascii=False))
    async def extract():
        values = await AIService(Model(), get_prompt_manager()).extract_knowledge_points("用绘画思维改善料理摆盘")
        async with async_session_factory() as db:
            await PointReconciliationService(db).reconcile(await db.get(ContentItem, content_id), values)
            await db.commit()
    asyncio.run(extract())
    points = client.get(f"/api/v1/points?kb_id={kb['id']}", headers=headers).json()["data"]
    assert len(points) == 3 and {point["title"] for point in points} == {point["title"] for point in sample}
    topics = [add_topic(client, headers, kb["id"], name, tree(client, headers, kb["id"])["version"]) for name in ["配色", "烹饪技巧", "摆盘"]]
    by_title = {point["title"]: point for point in points}
    placements = [("互补色搭配", 0, True), ("食材熟度控制", 1, True), ("摆盘中的色彩平衡", 2, True), ("摆盘中的色彩平衡", 0, False)]
    for title, index, primary in placements:
        response = client.post(f"/api/v1/organization/points/{by_title[title]['id']}/placement", headers=headers, json={"topic_id": topics[index]["id"], "is_primary": primary, "expected_version": tree(client, headers, kb["id"])["version"]})
        assert response.status_code == 200, response.text
    assert len(tree(client, headers, kb["id"])["placements"]) == 4
    tags = client.get("/api/v1/organization/tags", headers=headers).json()["data"]
    color = next(tag for tag in tags if tag["name"] == "配色")
    assert client.post(f"/api/v1/organization/tags/{color['id']}/aliases", headers=headers, json={"name": "颜色搭配"}).status_code == 200
    first_point = by_title["互补色搭配"]
    assert client.patch(f"/api/v1/points/{first_point['id']}", headers=headers, json={"expected_version": first_point["version"], "tags": ["配色", "颜色搭配"]}).status_code == 200
    response = client.post("/api/v1/exports", headers=headers, json={"kb_ids": [kb["id"]]})
    with ZipFile(io.BytesIO(response.content)) as archive:
        data = json.loads(archive.read(f"{kb['id']}/knowledge.json"))
        assert len(data["points"]) == 3 and len(data["placements"]) == 4 and data["point_tags"]
        assert data["tag_aliases"][0]["normalized_name"] == "颜色搭配"
        assert next(point for point in data["points"] if point["id"] == first_point["id"])["tags"] == ["配色"]
        assert all(point["content_id"] == content_id for point in data["points"])
