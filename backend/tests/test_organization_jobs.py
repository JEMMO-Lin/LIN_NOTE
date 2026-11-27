import asyncio
import json
from types import SimpleNamespace

from sqlalchemy import select
from app.core.config import settings
from app.core.database import async_session_factory
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from app.models.organization import OrganizationJob, TopicSummary
from app.services.organization_job_service import execute_organization_job
from test_api_workflows import create_kb, register_and_login
from test_topics import add_topic, tree


def setup_job(client, monkeypatch, kind="generate", topic_id=None):
    headers = register_and_login(client, "organization-job")
    kb = create_kb(client, headers)
    async def seed():
        async with async_session_factory() as db:
            content = ContentItem(kb_id=kb["id"], title="配色文章", original_text="保留原文", distilled_text="互补色搭配知识", source_type="text", status="processed")
            db.add(content)
            await db.flush()
            point = KnowledgePoint(kb_id=kb["id"], content_id=content.id, title="互补色搭配", content="选择色相环中的相对色相。")
            db.add(point)
            await db.commit()
            return str(point.id)
    point_id = asyncio.run(seed())
    async def queued_only(*args):
        pass
    monkeypatch.setattr(settings, "organization_task_backend", "background")
    monkeypatch.setattr("app.api.v1.organization.execute_organization_job", queued_only)
    payload = {"kind": kind, "request_key": "test-request", "expected_version": 0, "topic_id": topic_id}
    response = client.post(f"/api/v1/organization/kb/{kb['id']}/jobs", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    return headers, kb, point_id, response.json()["data"], payload


def test_job_is_idempotent_and_publishes_only_after_acceptance(client, monkeypatch):
    headers, kb, point_id, job, payload = setup_job(client, monkeypatch)
    again = client.post(f"/api/v1/organization/kb/{kb['id']}/jobs", headers=headers, json=payload).json()["data"]
    assert again["id"] == job["id"]
    class Model:
        async def complete(self, prompt, **kwargs):
            assert point_id in prompt and "互补色" in prompt
            return SimpleNamespace(content=json.dumps({"nodes": [{"key": "colors", "name": "配色"}],
                "placements": [{"point_id": point_id, "topic_key": "colors", "ambiguous": True, "reason": "依据正文主题"}]}))
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", scoped_router(Model()))
    asyncio.run(execute_organization_job(job["id"]))
    assert tree(client, headers, kb["id"])["nodes"] == []
    finished = client.get(f"/api/v1/organization/jobs/{job['id']}", headers=headers).json()["data"]
    assert finished["status"] == "succeeded" and finished["scope"]["proposal"]
    accepted = client.post(f"/api/v1/organization/jobs/{job['id']}/accept", headers=headers)
    assert accepted.status_code == 200, accepted.text
    structure = tree(client, headers, kb["id"])
    assert structure["nodes"][0]["name"] == "配色"
    assert structure["placements"][0]["point_id"] == point_id
    assert client.post(f"/api/v1/organization/jobs/{job['id']}/accept", headers=headers).status_code == 200


def test_cancelled_or_outdated_jobs_do_not_publish(client, monkeypatch):
    headers, kb, point_id, job, _ = setup_job(client, monkeypatch)
    add_topic(client, headers, kb["id"], "人工章节", 0)
    class NeverCalled:
        called = False
        async def complete(self, *args, **kwargs):
            NeverCalled.called = True
            raise AssertionError("stale input must be rejected before a model call")
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", scoped_router(NeverCalled()))
    asyncio.run(execute_organization_job(job["id"]))
    assert not NeverCalled.called
    assert client.get(f"/api/v1/organization/jobs/{job['id']}", headers=headers).json()["data"]["status"] == "failed"
    payload = {"kind": "generate", "expected_version": 1, "request_key": "cancel-me"}
    job = client.post(f"/api/v1/organization/kb/{kb['id']}/jobs", headers=headers, json=payload).json()["data"]
    client.post(f"/api/v1/organization/jobs/{job['id']}/cancel", headers=headers)
    asyncio.run(execute_organization_job(job["id"]))
    assert client.get(f"/api/v1/organization/jobs/{job['id']}", headers=headers).json()["data"]["status"] == "cancelled"
    assert len(tree(client, headers, kb["id"])["nodes"]) == 1


def test_queue_failure_is_persisted_not_reported_as_enqueued(client, monkeypatch):
    headers = register_and_login(client, "queue-fail")
    kb = create_kb(client, headers)
    monkeypatch.setattr(settings, "organization_task_backend", "celery")
    def unavailable(*args, **kwargs):
        raise ConnectionError("test broker down")
    monkeypatch.setattr("app.workers.organization_tasks.process_organization_job.apply_async", unavailable)
    response = client.post(f"/api/v1/organization/kb/{kb['id']}/jobs", headers=headers,
                           json={"kind": "generate", "request_key": "fail-queue", "expected_version": 0})
    assert response.json()["data"]["status"] == "failed"
    assert "队列" in response.json()["data"]["error"]


def test_cancel_during_model_call_discards_result(client, monkeypatch):
    headers, kb, point_id, job, _ = setup_job(client, monkeypatch)
    class Model:
        async def complete(self, *args, **kwargs):
            from app.services.organization_job_service import OrganizationJobService
            async with async_session_factory() as db:
                await OrganizationJobService(db).cancel(headers_user_id, job["id"])
                await db.commit()
            return SimpleNamespace(content=json.dumps({"nodes": [{"key": "x", "name": "Discard"}], "placements": []}))
    headers_user_id = client.get("/api/v1/auth/me", headers=headers).json()["data"]["id"]
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", scoped_router(Model()))
    asyncio.run(execute_organization_job(job["id"]))
    result = client.get(f"/api/v1/organization/jobs/{job['id']}", headers=headers).json()["data"]
    assert result["status"] == "cancelled" and "proposal" not in result["scope"]
    assert tree(client, headers, kb["id"])["nodes"] == []


def test_summary_versions_failure_and_deleted_source_redaction(client, monkeypatch):
    headers, kb, point_id, _, _ = setup_job(client, monkeypatch)
    topic = add_topic(client, headers, kb["id"], "配色", 0)
    client.post(f"/api/v1/organization/points/{point_id}/placement", headers=headers,
                json={"topic_id": topic["id"], "expected_version": 1})
    class Model:
        async def complete(self, *args, **kwargs):
            return SimpleNamespace(content=json.dumps({"body": f"互补色搭配 [{point_id}]", "cited_point_ids": [point_id]}))
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", scoped_router(Model()))
    def new_summary(key):
        return client.post(f"/api/v1/organization/kb/{kb['id']}/jobs", headers=headers, json={
            "kind": "summary", "request_key": key, "topic_id": topic["id"],
            "expected_version": tree(client, headers, kb["id"])["version"],
        }).json()["data"]
    job = new_summary("summary-success")
    asyncio.run(execute_organization_job(job["id"]))
    detail = client.get(f"/api/v1/organization/topics/{topic['id']}", headers=headers).json()["data"]
    assert detail["summary"]["body"].startswith("互补色") and len(detail["summary"]["sources"]) == 1
    class BrokenModel:
        async def complete(self, *args, **kwargs):
            raise ConnectionError("private provider response")
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", scoped_router(BrokenModel()))
    job = new_summary("summary-failure")
    asyncio.run(execute_organization_job(job["id"]))
    assert client.get(f"/api/v1/organization/jobs/{job['id']}", headers=headers).json()["data"]["status"] == "failed"
    history = client.get(f"/api/v1/organization/topics/{topic['id']}/summaries", headers=headers).json()["data"]
    assert history["total"] == 1 and history["versions"][0]["body"] == detail["summary"]["body"]
    content_id = detail["summary"]["sources"][0]["content_id"]
    assert client.delete(f"/api/v1/contents/{content_id}", headers=headers).status_code == 200
    hidden = client.get(f"/api/v1/organization/topics/{topic['id']}/summaries", headers=headers).json()["data"]["versions"][0]
    assert hidden["unavailable"] and not hidden["body"] and not hidden["sources"]


def scoped_router(model):
    async def resolve(*args, **kwargs):
        return model
    return resolve
