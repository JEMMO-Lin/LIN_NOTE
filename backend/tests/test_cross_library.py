import asyncio
import json
from types import SimpleNamespace
from sqlalchemy import select
from app.core.config import settings
from app.core.database import async_session_factory
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from app.models.organization import OrganizationJob
from app.schemas.organization import OrganizationRequest
from app.services.organization_job_service import (
    OrganizationJobService,
    execute_organization_job,
)
from test_api_workflows import create_kb, register_and_login
from test_topics import add_topic, tree


def test_cross_export_labels_linked_sources_and_omits_unselected_originals(client):
    import io
    from zipfile import ZipFile

    headers = register_and_login(client, "cross-export")
    source, target = create_kb(client, headers), create_kb(client, headers, "Target")
    content, point = seed(source["id"])
    node = add_topic(client, headers, target["id"], "Related", 0)
    response = client.post(
        f"/api/v1/organization/points/{point}/placement",
        headers=headers,
        json={
            "topic_id": node["id"],
            "expected_version": 0,
            "expected_target_version": 1,
            "is_primary": False,
        },
    )
    assert response.status_code == 200
    exported = client.post(
        "/api/v1/exports",
        headers=headers,
        json={"kb_ids": [target["id"]], "format": "markdown", "include_original": True},
    )
    assert exported.status_code == 200, exported.text
    with ZipFile(io.BytesIO(exported.content)) as archive:
        data = json.loads(archive.read(f"{target['id']}/knowledge.json"))
        assert data["linked_knowledge"]["points"][0]["id"] == point
        assert data["linked_knowledge"]["materials"][0]["kb_id"] == source["id"]
        assert "original_text" not in data["linked_knowledge"]["materials"][0]
        assert (
            "Shared color concept"
            in archive.read(f"{target['id']}/knowledge.md").decode()
        )


def test_joint_wiki_scopes_are_canonical_and_membership_changes_take_effect(
    client, monkeypatch
):
    headers = register_and_login(client, "joint-wiki")
    first, second = create_kb(client, headers), create_kb(client, headers, "Second")
    seed(first["id"])
    seed(second["id"])
    folder = create_folder(client, headers)
    move(client, headers, first, folder["id"])
    monkeypatch.setattr(settings, "llm_wiki_publish_threshold", 1)

    async def answer(self, question, context):
        return "Answer grounded in: " + context

    monkeypatch.setattr("app.services.ai_service.AIService.answer", answer)

    def ask(scope):
        response = client.post(
            "/api/v1/points/ask",
            headers=headers,
            json={"question": "color knowledge?", **scope},
        )
        assert response.status_code == 200, response.text
        return response.json()["data"]

    both = ask({"kb_ids": [first["id"], second["id"]]})
    assert not both["wiki_hit"]
    assert ask({"kb_ids": [second["id"], first["id"]]})["wiki_hit"]
    assert not ask({"kb_ids": [first["id"]]})["wiki_hit"]
    one_folder = ask({"folder_id": folder["id"]})
    assert not one_folder["wiki_hit"] and len(one_folder["sources"]) == 1
    move(client, headers, second, folder["id"])
    changed = ask({"folder_id": folder["id"]})
    assert not changed["wiki_hit"] and len(changed["sources"]) == 2
    assert (
        client.delete(f"/api/v1/kb/{first['id']}", headers=headers).status_code == 200
    )
    entries = client.get("/api/v1/wiki?published_only=false", headers=headers).json()[
        "data"
    ]
    assert all(not entry["answer"] and not entry["sources"] for entry in entries)


def seed(kb_id, title="Shared color concept"):
    async def run():
        async with async_session_factory() as db:
            item = ContentItem(
                kb_id=kb_id,
                title=title,
                source_type="text",
                original_text="Original evidence",
                distilled_text="Color theory knowledge",
                status="processed",
            )
            db.add(item)
            await db.flush()
            point = KnowledgePoint(
                kb_id=kb_id,
                content_id=item.id,
                title=title,
                content="Color balance in drawing and plating.",
            )
            db.add(point)
            await db.commit()
            return str(item.id), str(point.id)

    return asyncio.run(run())


def create_folder(client, headers, name="Folder"):
    response = client.post("/api/v1/folders", headers=headers, json={"name": name})
    assert response.status_code == 200, response.text
    assert response.json()["data"]["auto_classify"] is False
    return response.json()["data"]


def move(client, headers, kb, folder_id):
    current = client.get(f"/api/v1/kb/{kb['id']}", headers=headers).json()["data"]
    result = client.patch(
        f"/api/v1/kb/{kb['id']}",
        headers=headers,
        json={"folder_id": folder_id, "expected_version": current["version"]},
    )
    assert result.status_code == 200, result.text
    return result.json()["data"]


def test_folder_lifecycle_and_membership_queries_are_authorized(client):
    headers = register_and_login(client, "folders")
    first, second = create_kb(client, headers), create_kb(client, headers, "Second")
    _, point = seed(first["id"])
    folder = create_folder(client, headers)
    move(client, headers, first, folder["id"])
    query = {"query": "color", "folder_id": folder["id"], "mode": "keyword"}
    assert [
        hit["point_id"]
        for hit in client.post("/api/v1/search", headers=headers, json=query).json()[
            "data"
        ]
    ] == [point]
    move(client, headers, first, None)
    assert (
        client.post("/api/v1/search", headers=headers, json=query).json()["data"] == []
    )
    move(client, headers, second, folder["id"])
    other = register_and_login(client, "foreign-folder")
    assert client.post("/api/v1/search", headers=other, json=query).status_code == 404
    assert (
        client.patch(
            f"/api/v1/kb/{second['id']}",
            headers=other,
            json={"folder_id": folder["id"], "expected_version": 0},
        ).status_code
        == 403
    )
    assert (
        client.delete(
            f"/api/v1/folders/{folder['id']}?expected_version=0", headers=headers
        ).status_code
        == 200
    )
    assert (
        client.get(f"/api/v1/kb/{second['id']}", headers=headers).json()["data"][
            "folder_id"
        ]
        is None
    )
    assert client.get(f"/api/v1/kb/{first['id']}", headers=headers).status_code == 200


def test_create_library_in_folder_is_atomic_and_ownership_checked(client):
    headers = register_and_login(client, "create-folder-kb")
    other = register_and_login(client, "create-folder-kb-other")
    folder = create_folder(client, headers, "写作计划")
    created = client.post(
        "/api/v1/kb",
        headers=headers,
        json={"name": "写作积累", "folder_id": folder["id"]},
    )
    assert created.status_code == 200, created.text
    kb = created.json()["data"]
    assert kb["folder_id"] == folder["id"]
    persisted = client.get(f"/api/v1/kb/{kb['id']}", headers=headers).json()["data"]
    assert persisted["folder_id"] == folder["id"]
    listed = client.get("/api/v1/kb", headers=headers).json()["data"]
    assert [item["id"] for item in listed] == [kb["id"]]
    assert listed[0]["folder_id"] == folder["id"]

    foreign = client.post(
        "/api/v1/kb",
        headers=other,
        json={"name": "越权写入", "folder_id": folder["id"]},
    )
    assert foreign.status_code == 404, foreign.text
    assert client.get("/api/v1/kb", headers=other).json()["data"] == []

    missing_id = "00000000-0000-0000-0000-000000000000"
    missing = client.post(
        "/api/v1/kb",
        headers=headers,
        json={"name": "不存在文件夹", "folder_id": missing_id},
    )
    assert missing.status_code == 404, missing.text
    assert [
        item["id"]
        for item in client.get("/api/v1/kb", headers=headers).json()["data"]
    ] == [kb["id"]]

    ungrouped = client.post(
        "/api/v1/kb", headers=headers, json={"name": "暂不分组"}
    )
    assert ungrouped.status_code == 200, ungrouped.text
    assert ungrouped.json()["data"]["folder_id"] is None

    deleted = create_folder(client, headers, "将删除")
    assert (
        client.delete(
            f"/api/v1/folders/{deleted['id']}?expected_version=0", headers=headers
        ).status_code
        == 200
    )
    stale = client.post(
        "/api/v1/kb",
        headers=headers,
        json={"name": "已删文件夹", "folder_id": deleted["id"]},
    )
    assert stale.status_code == 404, stale.text
    names = [
        item["name"]
        for item in client.get("/api/v1/kb", headers=headers).json()["data"]
    ]
    assert "不存在文件夹" not in names and "已删文件夹" not in names


def test_manual_cross_link_retains_source_and_disappears_after_source_deletion(client):
    headers = register_and_login(client, "manual-cross")
    source, target = create_kb(client, headers), create_kb(client, headers, "Target")
    content, point = seed(source["id"])
    node = add_topic(client, headers, target["id"], "Target topic", 0)
    payload = {
        "topic_id": node["id"],
        "expected_version": 0,
        "expected_target_version": 1,
        "is_primary": False,
    }
    bad = {**payload, "is_primary": True}
    assert (
        client.post(
            f"/api/v1/organization/points/{point}/placement", headers=headers, json=bad
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"/api/v1/organization/points/{point}/placement",
            headers=headers,
            json=payload,
        ).status_code
        == 200
    )
    detail = client.get(
        f"/api/v1/organization/topics/{node['id']}", headers=headers
    ).json()["data"]
    assert (
        detail["points"][0]["kb_id"] == source["id"] and len(detail["materials"]) == 1
    )
    results = client.post(
        "/api/v1/search",
        headers=headers,
        json={"query": "color", "kb_id": target["id"], "mode": "keyword"},
    ).json()["data"]
    assert (
        results[0]["point_id"] == point
        and results[0]["content_id"] == content
        and results[0]["kb_id"] == source["id"]
    )
    results = client.post(
        "/api/v1/search",
        headers=headers,
        json={
            "query": "color",
            "kb_ids": [source["id"], target["id"]],
            "mode": "keyword",
        },
    ).json()["data"]
    assert len(results) == 1
    other = register_and_login(client, "no-cross-access")
    assert (
        client.get(
            f"/api/v1/organization/topics/{node['id']}", headers=other
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/v1/search",
            headers=other,
            json={"query": "color", "kb_ids": [source["id"]]},
        ).status_code
        == 403
    )
    assert (
        client.delete(f"/api/v1/kb/{source['id']}", headers=headers).status_code == 200
    )
    assert (
        client.get(f"/api/v1/organization/topics/{node['id']}", headers=headers).json()[
            "data"
        ]["points"]
        == []
    )
    assert (
        client.post(
            "/api/v1/search",
            headers=headers,
            json={"query": "color", "kb_id": target["id"]},
        ).json()["data"]
        == []
    )
    assert client.get(f"/api/v1/kb/{target['id']}", headers=headers).status_code == 200


def test_automatic_cross_classification_switch_and_explicit_acceptance(
    client, monkeypatch
):
    headers = register_and_login(client, "automatic-cross")
    source, target = create_kb(client, headers), create_kb(client, headers, "Target")
    source_content, point = seed(source["id"])
    node = add_topic(client, headers, target["id"], "Color theory", 0)
    folder = create_folder(client, headers)
    move(client, headers, source, folder["id"])
    move(client, headers, target, folder["id"])
    uid = client.get("/api/v1/auth/me", headers=headers).json()["data"]["id"]

    class Model:
        async def complete(self, prompt, **kwargs):
            assert node["id"] in prompt and point in prompt
            return SimpleNamespace(
                content=json.dumps(
                    {
                        "nodes": [],
                        "placements": [
                            {
                                "point_id": point,
                                "topic_key": node["id"],
                                "primary": False,
                                "ambiguous": False,
                            }
                        ],
                    }
                )
            )

    async def router(*args):
        return Model()

    monkeypatch.setattr(
        "app.services.organization_job_service.get_user_llm_router", router
    )

    def automatic(key):
        async def run():
            async with async_session_factory() as db:
                job, _ = await OrganizationJobService(db).create(
                    uid,
                    source["id"],
                    OrganizationRequest(
                        kind="classify",
                        request_key=key,
                        expected_version=tree(client, headers, source["id"])["version"],
                        content_id=source_content,
                    ),
                    automatic=True,
                )
                job_id = str(job.id)
                await db.commit()
            await execute_organization_job(job_id)
            return job_id

        return asyncio.run(run())

    job_id = automatic("off")
    job = client.get(f"/api/v1/organization/jobs/{job_id}", headers=headers).json()[
        "data"
    ]
    assert job["status"] == "succeeded" and not job["scope"]["applied"]
    assert tree(client, headers, target["id"])["placements"] == []
    assert (
        client.post(
            f"/api/v1/organization/jobs/{job_id}/accept", headers=headers
        ).status_code
        == 200
    )
    assert len(tree(client, headers, target["id"])["placements"]) == 1
    assert (
        client.get("/api/v1/folders", headers=headers).json()["data"][0][
            "auto_classify"
        ]
        is False
    )
    enable = client.patch(
        f"/api/v1/folders/{folder['id']}",
        headers=headers,
        json={"name": "Folder", "auto_classify": True, "expected_version": 0},
    ).json()["data"]
    job_id = automatic("on")
    assert (
        client.get(f"/api/v1/organization/jobs/{job_id}", headers=headers).json()[
            "data"
        ]["scope"]["applied"]
        is True
    )
    assert (
        client.patch(
            f"/api/v1/folders/{folder['id']}",
            headers=headers,
            json={
                "name": "Folder",
                "auto_classify": False,
                "expected_version": enable["version"],
            },
        ).status_code
        == 200
    )
    job_id = automatic("off-again")
    assert (
        client.get(f"/api/v1/organization/jobs/{job_id}", headers=headers).json()[
            "data"
        ]["scope"]["applied"]
        is False
    )
    assert len(tree(client, headers, target["id"])["placements"]) == 1
