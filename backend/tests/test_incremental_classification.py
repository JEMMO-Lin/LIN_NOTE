"""Incremental automatic classification, duplicate suggestions and concurrency."""
import asyncio
from datetime import datetime, timezone
import json
from types import SimpleNamespace
import uuid

from sqlalchemy import select

from app.core.config import settings
from app.core.database import async_session_factory
from app.core.exceptions import ValidationError
from app.models.content_item import ContentItem
from app.models.knowledge_base import KnowledgeBase
from app.models.knowledge_point import KnowledgePoint
from app.models.organization import OrganizationJob
from app.schemas.organization import OrganizationRequest
from app.services.organization_job_service import (
    OrganizationJobService,
    execute_organization_job,
)
from app.workers.organization_dispatch import dispatch_classification, prepare_classification
from test_api_workflows import create_kb, register_and_login
from test_topics import add_topic, tree


def user_id_of(client, headers):
    return client.get("/api/v1/auth/me", headers=headers).json()["data"]["id"]


def seed_content(kb_id, title, points, *, merge_status="active", distilled="提纯知识"):
    async def run():
        async with async_session_factory() as db:
            content = ContentItem(
                kb_id=kb_id,
                title=title,
                original_text=f"{title}原文",
                distilled_text=distilled,
                source_type="text",
                status="processed",
                merge_status=merge_status,
            )
            db.add(content)
            await db.flush()
            point_ids = []
            for spec in points:
                point = KnowledgePoint(
                    kb_id=kb_id,
                    content_id=content.id,
                    title=spec["title"],
                    content=spec["content"],
                    archived=spec.get("archived", False),
                    version=spec.get("version", 0),
                )
                db.add(point)
                await db.flush()
                point_ids.append(str(point.id))
            await db.commit()
            return str(content.id), point_ids
    return asyncio.run(run())


class ScriptedModel:
    source = "none"

    def __init__(self, handler):
        self.handler = handler
        self.calls = 0
        self.prompts = []

    async def complete(self, prompt, **kwargs):
        self.calls += 1
        self.prompts.append(prompt)
        value = self.handler(prompt, self.calls)
        if isinstance(value, Exception):
            raise value
        if isinstance(value, str):
            return SimpleNamespace(content=value)
        return SimpleNamespace(content=json.dumps(value, ensure_ascii=False))


def fake_router(model):
    async def resolve(*args, **kwargs):
        return model
    return resolve


def batch_from_prompt(prompt):
    return json.loads(prompt.rsplit("知识点：", 1)[1])


def run_prepare(content_id, processing_job_id="proc-1"):
    async def run():
        async with async_session_factory() as db:
            item = await db.get(ContentItem, content_id)
            if item is None:
                return "missing", None
            job_id = await prepare_classification(db, item, processing_job_id)
            await db.commit()
            refreshed = await db.get(ContentItem, content_id)
            metadata = (refreshed.metadata_json or {}) if refreshed else {}
            return job_id, metadata.get("classification_job_id")
    return asyncio.run(run())


def list_jobs(kb_id):
    async def run():
        async with async_session_factory() as db:
            return list(
                await db.scalars(
                    select(OrganizationJob)
                    .where(OrganizationJob.kb_id == kb_id)
                    .order_by(OrganizationJob.created_at.asc())
                )
            )
    return asyncio.run(run())


def get_job(job_id):
    async def run():
        async with async_session_factory() as db:
            return await db.get(OrganizationJob, job_id)
    return asyncio.run(run())


def seed_legacy_job(user_id, kb_id, request_key, content_id, version, **scope_extra):
    async def run():
        async with async_session_factory() as db:
            kb = await db.get(KnowledgeBase, kb_id)
            job = OrganizationJob(
                user_id=user_id,
                kb_id=kb_id,
                request_key=request_key,
                kind="classify",
                input_version=version,
                status="pending",
                progress=0,
                scope={
                    "topic_id": None,
                    "content_id": content_id,
                    "automatic": True,
                    "target_versions": {str(kb_id): version},
                    "source_membership_version": kb.version,
                    "folder_id": None,
                    "folder_version": None,
                    "model_source": "none",
                    **scope_extra,
                },
                created_at=datetime.now(timezone.utc),
            )
            db.add(job)
            await db.commit()
            return str(job.id)
    return asyncio.run(run())


def make_topic_handler(topic_id, ambiguous=True, *, new_node=False):
    def handler(prompt, _call):
        batch = batch_from_prompt(prompt)
        placements = [
            {
                "point_id": point["id"],
                "topic_key": "new-topic" if new_node else topic_id,
                "primary": True,
                "ambiguous": ambiguous,
                "reason": "测试归类",
            }
            for point in batch
        ]
        nodes = (
            [{"key": "new-topic", "name": "新章节", "description": "测试"}]
            if new_node
            else []
        )
        return {"nodes": nodes, "placements": placements}
    return handler


def test_automatic_classification_scopes_to_trigger_content_and_keeps_candidates(
    client, monkeypatch
):
    headers = register_and_login(client, "incremental-auto")
    uid = user_id_of(client, headers)
    source_kb = create_kb(client, headers, "增量来源库")
    target_kb = create_kb(client, headers, "增量候选库")
    folder = client.post("/api/v1/folders", headers=headers, json={"name": "增量文件夹"}).json()["data"]
    for kb in (source_kb, target_kb):
        current = client.get(f"/api/v1/kb/{kb['id']}", headers=headers).json()["data"]
        moved = client.patch(
            f"/api/v1/kb/{kb['id']}",
            headers=headers,
            json={"folder_id": folder["id"], "expected_version": current["version"]},
        )
        assert moved.status_code == 200, moved.text
    source_topic = add_topic(client, headers, source_kb["id"], "已有章节", 0)
    target_topic = add_topic(client, headers, target_kb["id"], "跨库候选章节", 0)
    content_a, [a1, a2, a_archived] = seed_content(
        source_kb["id"],
        "触发资料A",
        [
            {"title": "有效点一", "content": "触发资料A有效点一正文"},
            {"title": "有效点二", "content": "触发资料A有效点二正文"},
            {"title": "归档点", "content": "不应进入模型", "archived": True},
        ],
    )
    content_b, [b1] = seed_content(
        source_kb["id"], "无关资料B", [{"title": "无关点", "content": "不应进入模型B"}]
    )
    model = ScriptedModel(make_topic_handler(source_topic["id"], ambiguous=True))
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", fake_router(model))
    monkeypatch.setattr(settings, "organization_auto_classify", True)
    version_before = tree(client, headers, source_kb["id"])["version"]

    job_id, metadata_job_id = run_prepare(content_a, "proc-a")
    assert job_id and job_id == metadata_job_id
    assert tree(client, headers, source_kb["id"])["version"] == version_before
    jobs = list_jobs(source_kb["id"])
    assert len(jobs) == 1
    job = jobs[0]
    assert job.status == "pending"
    assert job.scope["content_id"] == content_a
    assert job.scope["automatic"] is True
    assert isinstance(job.scope.get("dedup_key"), str) and len(job.scope["dedup_key"]) == 64
    assert "points" not in job.scope
    scope_text = json.dumps(job.scope, ensure_ascii=False)
    for plaintext in ("有效点一", "有效点一正文", "有效点二", "有效点二正文", "触发资料A"):
        assert plaintext not in scope_text
    assert model.calls == 0

    asyncio.run(execute_organization_job(job_id))
    assert model.calls == 1
    prompt = model.prompts[0]
    batch = batch_from_prompt(prompt)
    assert {point["id"] for point in batch} == {a1, a2}
    assert a_archived not in prompt and b1 not in prompt and "无关资料B" not in prompt
    assert source_topic["id"] in prompt and target_topic["id"] in prompt
    assert "已有章节" in prompt and "跨库候选章节" in prompt
    finished = get_job(job_id)
    assert finished.status == "succeeded"
    assert finished.scope.get("applied") is False
    placements = finished.scope["proposal"]["placements"]
    assert {item["point_id"] for item in placements} == {a1, a2}
    assert b1 not in {item["point_id"] for item in placements}
    assert tree(client, headers, source_kb["id"])["placements"] == []
    assert {node["id"] for node in tree(client, headers, source_kb["id"])["nodes"]} == {source_topic["id"]}
    assert {node["id"] for node in tree(client, headers, target_kb["id"])["nodes"]} == {target_topic["id"]}
    assert content_b  # second material remains present and unplaced


def test_automatic_duplicate_triggers_reuse_inflight_and_suggestion_but_not_changed_input(
    client, monkeypatch
):
    headers = register_and_login(client, "incremental-dedupe")
    kb = create_kb(client, headers, "增量去重库")
    topic = add_topic(client, headers, kb["id"], "现有章节", 0)
    content_a, [a1] = seed_content(
        kb["id"], "资料A", [{"title": "A知识点", "content": "资料A原始正文"}]
    )
    content_b, [b1] = seed_content(
        kb["id"], "资料B", [{"title": "B知识点", "content": "资料B正文"}]
    )
    model = ScriptedModel(make_topic_handler(topic["id"], ambiguous=True))
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", fake_router(model))
    monkeypatch.setattr(settings, "organization_auto_classify", True)

    first_id, first_meta = run_prepare(content_a, "proc-a-1")
    second_id, second_meta = run_prepare(content_a, "proc-a-2")
    assert first_id == first_meta
    assert second_id is None
    assert second_meta == first_id
    jobs = list_jobs(kb["id"])
    assert len(jobs) == 1
    assert model.calls == 0

    asyncio.run(execute_organization_job(first_id))
    assert model.calls == 1
    assert {point["id"] for point in batch_from_prompt(model.prompts[0])} == {a1}
    first_job = get_job(first_id)
    assert first_job.status == "succeeded" and first_job.scope.get("applied") is False

    # A completed but unprocessed suggestion is reused without another model call.
    after_suggestion_id, after_meta = run_prepare(content_a, "proc-a-3")
    assert after_suggestion_id is None and after_meta == first_id
    assert len(list_jobs(kb["id"])) == 1
    assert model.calls == 1
    before_again = get_job(first_id).scope["proposal"]
    asyncio.run(execute_organization_job(first_id))
    assert model.calls == 1
    assert get_job(first_id).scope["proposal"] == before_again

    # A different material gets its own identity and its own points, never merged or lost.
    second_content_id, _ = run_prepare(content_b, "proc-b-1")
    assert second_content_id and second_content_id != first_id
    assert len(list_jobs(kb["id"])) == 2
    asyncio.run(execute_organization_job(second_content_id))
    assert model.calls == 2
    assert {point["id"] for point in batch_from_prompt(model.prompts[1])} == {b1}
    assert {item["point_id"] for item in get_job(second_content_id).scope["proposal"]["placements"]} == {b1}
    assert {item["point_id"] for item in get_job(first_id).scope["proposal"]["placements"]} == {a1}

    # Editing the trigger point input invalidates the old suggestion identity.
    tree_version = tree(client, headers, kb["id"])["version"]
    edited = client.patch(
        f"/api/v1/points/{a1}",
        headers=headers,
        json={"content": "资料A修改后的正文", "expected_version": 0},
    )
    assert edited.status_code == 200, edited.text
    new_tree_version = tree(client, headers, kb["id"])["version"]
    assert new_tree_version != tree_version
    changed_id, changed_meta = run_prepare(content_a, "proc-a-4")
    assert changed_id and changed_id != first_id and changed_id == changed_meta
    assert len(list_jobs(kb["id"])) == 3
    asyncio.run(execute_organization_job(changed_id))
    assert model.calls == 3
    assert "资料A修改后的正文" in model.prompts[2]
    assert get_job(first_id).scope["proposal"]["placements"][0]["point_id"] == a1
    assert get_job(changed_id).scope["proposal"]["placements"][0]["point_id"] == a1


def test_automatic_classification_never_falls_back_when_material_or_points_disappear(
    client, monkeypatch
):
    headers = register_and_login(client, "incremental-no-fallback")
    kb = create_kb(client, headers, "无回退库")
    topic = add_topic(client, headers, kb["id"], "现有章节", 0)
    content_a, [a1] = seed_content(kb["id"], "将删除资料", [{"title": "A点", "content": "A正文"}])
    content_b, [b1] = seed_content(kb["id"], "保留资料", [{"title": "B点", "content": "B正文"}])
    archived_only, _ = seed_content(
        kb["id"],
        "无有效点资料",
        [{"title": "归档点", "content": "不参与", "archived": True}],
    )
    content_d, [d1] = seed_content(kb["id"], "将删点资料", [{"title": "D点", "content": "D正文"}])
    model = ScriptedModel(make_topic_handler(topic["id"], ambiguous=True))
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", fake_router(model))
    monkeypatch.setattr(settings, "organization_auto_classify", True)

    # Material disappears after the job was created: fail with zero model calls, never whole library.
    job_a, _ = run_prepare(content_a, "proc-a")
    assert job_a
    deleted = client.delete(f"/api/v1/contents/{content_a}", headers=headers)
    assert deleted.status_code == 200, deleted.text
    asyncio.run(execute_organization_job(job_a))
    assert model.calls == 0
    failed_a = get_job(job_a)
    assert failed_a.status == "failed"
    assert "proposal" not in failed_a.scope
    assert failed_a.scope.get("model_calls", 0) == 0
    assert b1  # unrelated point untouched

    # Trigger material with only archived points does not create a job.
    before_jobs = len(list_jobs(kb["id"]))
    no_points_job, no_points_meta = run_prepare(archived_only, "proc-empty")
    assert no_points_job is None and no_points_meta is None
    assert len(list_jobs(kb["id"])) == before_jobs
    assert model.calls == 0

    # Active point disappears after creation: fail with zero model calls and do not use B.
    job_d, _ = run_prepare(content_d, "proc-d")
    assert job_d
    removed = client.delete(f"/api/v1/points/{d1}", headers=headers)
    assert removed.status_code == 200, removed.text
    asyncio.run(execute_organization_job(job_d))
    assert model.calls == 0
    failed_d = get_job(job_d)
    assert failed_d.status == "failed"
    assert "proposal" not in failed_d.scope

    # Automatic jobs without a trigger material scope are rejected instead of using the whole KB.
    version = tree(client, headers, kb["id"])["version"]

    async def create_auto_missing_scope():
        async with async_session_factory() as db:
            try:
                await OrganizationJobService(db).create(
                    user_id_of(client, headers),
                    kb["id"],
                    OrganizationRequest(
                        kind="classify",
                        request_key="auto-no-scope",
                        expected_version=version,
                    ),
                    automatic=True,
                )
            except ValidationError as exc:
                await db.rollback()
                return str(exc)
            await db.rollback()
            return None

    error = asyncio.run(create_auto_missing_scope())
    assert error and "触发资料" in error
    assert len(list_jobs(kb["id"])) == before_jobs + 1  # only job_d was added
    b_after = client.get(f"/api/v1/contents/{content_b}", headers=headers)
    assert b_after.status_code == 200
    assert model.calls == 0


def test_manual_scopes_dedupe_retry_and_old_suggestion_reuse(client, monkeypatch):
    headers = register_and_login(client, "incremental-manual")
    kb = create_kb(client, headers, "手动范围库")
    topic = add_topic(client, headers, kb["id"], "现有章节", 0)
    content_a, [a1] = seed_content(kb["id"], "资料A", [{"title": "A点", "content": "A正文"}])
    content_b, [b1] = seed_content(kb["id"], "资料B", [{"title": "B点", "content": "B正文"}])
    queued = []

    async def queued_only(job_id):
        queued.append(str(job_id))

    monkeypatch.setattr(settings, "organization_task_backend", "background")
    monkeypatch.setattr("app.api.v1.organization.execute_organization_job", queued_only)
    version = tree(client, headers, kb["id"])["version"]

    def post(payload):
        response = client.post(
            f"/api/v1/organization/kb/{kb['id']}/jobs", headers=headers, json=payload
        )
        return response

    # Same input/scope/version is deduped across different request keys.
    first = post({"kind": "generate", "request_key": "gen-1", "expected_version": version})
    assert first.status_code == 200, first.text
    job1 = first.json()["data"]["id"]
    assert queued == [job1]
    second = post({"kind": "generate", "request_key": "gen-2", "expected_version": version})
    assert second.status_code == 200, second.text
    assert second.json()["data"]["id"] == job1
    assert queued == [job1]
    same_key = post({"kind": "generate", "request_key": "gen-1", "expected_version": version})
    assert same_key.status_code == 200 and same_key.json()["data"]["id"] == job1
    assert queued == [job1]

    # Cancelled jobs are not reused; an explicit retry creates and dispatches a new job.
    cancelled = client.post(f"/api/v1/organization/jobs/{job1}/cancel", headers=headers)
    assert cancelled.status_code == 200 and cancelled.json()["data"]["status"] == "cancelled"
    retry_job = post({"kind": "generate", "request_key": "gen-3", "expected_version": version})
    assert retry_job.status_code == 200, retry_job.text
    job2 = retry_job.json()["data"]["id"]
    assert job2 != job1 and queued == [job1, job2]

    # Failed jobs are not reused; explicit retry creates another job.
    failing_model = ScriptedModel(lambda prompt, call: RuntimeError("provider unavailable"))
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", fake_router(failing_model))
    asyncio.run(execute_organization_job(job2))
    assert failing_model.calls == 1
    assert get_job(job2).status == "failed"
    retry_after_fail = post({"kind": "generate", "request_key": "gen-4", "expected_version": version})
    assert retry_after_fail.status_code == 200, retry_after_fail.text
    job3 = retry_after_fail.json()["data"]["id"]
    assert job3 not in {job1, job2} and queued == [job1, job2, job3]

    # Successful unprocessed proposal is reused without another dispatch or model call.
    working_model = ScriptedModel(make_topic_handler(topic["id"], ambiguous=True))
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", fake_router(working_model))
    asyncio.run(execute_organization_job(job3))
    assert working_model.calls == 1
    assert {point["id"] for point in batch_from_prompt(working_model.prompts[0])} == {a1, b1}
    assert get_job(job3).status == "succeeded" and get_job(job3).scope.get("applied") is False
    reused_suggestion = post({"kind": "generate", "request_key": "gen-5", "expected_version": version})
    assert reused_suggestion.status_code == 200, reused_suggestion.text
    assert reused_suggestion.json()["data"]["id"] == job3
    assert queued == [job1, job2, job3]
    assert working_model.calls == 1

    # Rejected suggestions are not reused; a new request can try again.
    rejected = client.post(f"/api/v1/organization/jobs/{job3}/reject", headers=headers)
    assert rejected.status_code == 200 and rejected.json()["data"]["scope"]["rejected"] is True
    after_reject = post({"kind": "generate", "request_key": "gen-6", "expected_version": version})
    assert after_reject.status_code == 200, after_reject.text
    job4 = after_reject.json()["data"]["id"]
    assert job4 not in {job1, job2, job3} and queued == [job1, job2, job3, job4]

    # Manual content scope filters to that material; different materials get separate tasks.
    classify_a = post({
        "kind": "classify", "request_key": "class-a-1", "expected_version": version,
        "content_id": content_a,
    })
    assert classify_a.status_code == 200, classify_a.text
    job_a = classify_a.json()["data"]["id"]
    assert queued[-1] == job_a
    classify_a_dup = post({
        "kind": "classify", "request_key": "class-a-2", "expected_version": version,
        "content_id": content_a,
    })
    assert classify_a_dup.status_code == 200 and classify_a_dup.json()["data"]["id"] == job_a
    classify_b = post({
        "kind": "classify", "request_key": "class-b-1", "expected_version": version,
        "content_id": content_b,
    })
    assert classify_b.status_code == 200, classify_b.text
    job_b = classify_b.json()["data"]["id"]
    assert job_b != job_a
    assert queued.count(job_a) == 1 and queued.count(job_b) == 1
    asyncio.run(execute_organization_job(job_a))
    asyncio.run(execute_organization_job(job_b))
    assert {point["id"] for point in batch_from_prompt(working_model.prompts[1])} == {a1}
    assert {point["id"] for point in batch_from_prompt(working_model.prompts[2])} == {b1}
    assert {p["point_id"] for p in get_job(job_a).scope["proposal"]["placements"]} == {a1}
    assert {p["point_id"] for p in get_job(job_b).scope["proposal"]["placements"]} == {b1}

    # Manual full-library scope remains all active points (no silent content narrowing).
    classify_all = post({
        "kind": "classify", "request_key": "class-all", "expected_version": version,
    })
    assert classify_all.status_code == 200, classify_all.text
    job_all = classify_all.json()["data"]["id"]
    assert job_all not in {job_a, job_b}
    asyncio.run(execute_organization_job(job_all))
    assert {point["id"] for point in batch_from_prompt(working_model.prompts[3])} == {a1, b1}

    # Stale versions still conflict and never enqueue a task.
    queued_before = len(queued)
    jobs_before = len(list_jobs(kb["id"]))
    stale = post({"kind": "generate", "request_key": "gen-stale", "expected_version": version - 1})
    assert stale.status_code == 409, stale.text
    assert len(queued) == queued_before
    assert len(list_jobs(kb["id"])) == jobs_before


def test_concurrent_structure_requests_serialize_identity_and_preserve_different_materials(
    client, monkeypatch
):
    headers = register_and_login(client, "incremental-concurrent")
    uid = user_id_of(client, headers)
    kb = create_kb(client, headers, "并发库")
    topic = add_topic(client, headers, kb["id"], "并发章节", 0)
    content_x, [x1] = seed_content(kb["id"], "并发资料X", [{"title": "X点", "content": "X正文"}])
    content_y, [y1] = seed_content(kb["id"], "并发资料Y", [{"title": "Y点", "content": "Y正文"}])
    version = tree(client, headers, kb["id"])["version"]

    async def create_one(key, content_id):
        async with async_session_factory() as db:
            job, created = await OrganizationJobService(db).create(
                uid,
                kb["id"],
                OrganizationRequest(
                    kind="classify",
                    request_key=key,
                    expected_version=version,
                    content_id=content_id,
                ),
                automatic=True,
            )
            job_id = str(job.id)
            await db.commit()
            return key, job_id, created

    async def gather_creates():
        return await asyncio.gather(
            create_one("x-1", content_x),
            create_one("y-1", content_y),
            create_one("x-2", content_x),
            create_one("y-2", content_y),
        )

    results = asyncio.run(gather_creates())
    by_key = {key: (job_id, created) for key, job_id, created in results}
    assert by_key["x-1"][0] == by_key["x-2"][0]
    assert by_key["y-1"][0] == by_key["y-2"][0]
    assert by_key["x-1"][0] != by_key["y-1"][0]
    assert sum(1 for _, _, created in results if created) == 2
    assert sorted(job_id for job_id, created in by_key.values() if created) == sorted(
        [by_key["x-1"][0], by_key["y-1"][0]]
    )
    jobs = list_jobs(kb["id"])
    assert len(jobs) == 2
    assert len({job.request_key for job in jobs}) == 2

    model = ScriptedModel(make_topic_handler(topic["id"], ambiguous=True))
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", fake_router(model))
    for job in jobs:
        asyncio.run(execute_organization_job(str(job.id)))
    assert model.calls == 2
    prompts_by_point = {
        point["id"] for prompt in model.prompts for point in batch_from_prompt(prompt)
    }
    assert prompts_by_point == {x1, y1}
    for prompt in model.prompts:
        ids = {point["id"] for point in batch_from_prompt(prompt)}
        assert ids in ({x1}, {y1})
    placements = {
        item["point_id"]
        for job in jobs
        for item in get_job(str(job.id)).scope["proposal"]["placements"]
    }
    assert placements == {x1, y1}


def test_concurrent_automatic_prepare_calls_create_and_dispatch_only_one_job(
    client, monkeypatch
):
    headers = register_and_login(client, "incremental-concurrent-prepare")
    kb = create_kb(client, headers, "并发自动准备库")
    add_topic(client, headers, kb["id"], "并发章节", 0)
    content_id, [point_id] = seed_content(
        kb["id"], "并发自动资料", [{"title": "并发点", "content": "并发正文"}]
    )
    monkeypatch.setattr(settings, "organization_auto_classify", True)
    monkeypatch.setattr(settings, "organization_task_backend", "background")
    dispatched = []

    async def queued_only(job_id):
        dispatched.append(str(job_id))

    monkeypatch.setattr("app.workers.organization_dispatch.execute_organization_job", queued_only)

    async def prepare_once(tag):
        async with async_session_factory() as db:
            item = await db.get(ContentItem, content_id)
            created_job = await prepare_classification(db, item, tag)
            await db.commit()
            if created_job:
                await dispatch_classification(created_job)
            refreshed = await db.get(ContentItem, content_id)
            metadata_job = (refreshed.metadata_json or {}).get("classification_job_id")
            return created_job, metadata_job

    async def gather_prepare():
        return await asyncio.gather(prepare_once("dup-1"), prepare_once("dup-2"))

    results = asyncio.run(gather_prepare())
    created_ids = [job_id for job_id, _ in results if job_id]
    metadata_ids = {metadata for _, metadata in results}
    assert len(created_ids) == 1
    assert len(metadata_ids) == 1
    assert dispatched == created_ids
    assert created_ids[0] in metadata_ids
    jobs = list_jobs(kb["id"])
    assert len(jobs) == 1
    assert str(jobs[0].id) == created_ids[0]
    assert jobs[0].scope["content_id"] == content_id
    model = ScriptedModel(make_topic_handler(
        client.get(f"/api/v1/organization/kb/{kb['id']}/tree", headers=headers).json()["data"]["nodes"][0]["id"],
        ambiguous=True,
    ))
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", fake_router(model))
    asyncio.run(execute_organization_job(dispatched[0]))
    assert model.calls == 1
    assert len(model.prompts) == 1
    assert {point["id"] for point in batch_from_prompt(model.prompts[0])} == {point_id}


def test_two_materials_same_library_first_version_change_requires_retry_not_bypass(
    client, monkeypatch
):
    headers = register_and_login(client, "incremental-two-materials")
    kb = create_kb(client, headers, "双资料版本库")
    topic = add_topic(client, headers, kb["id"], "现有章节", 0)
    content_a, [a1] = seed_content(kb["id"], "资料A", [{"title": "A点", "content": "A正文"}])
    content_b, [b1] = seed_content(kb["id"], "资料B", [{"title": "B点", "content": "B正文"}])
    model = ScriptedModel(make_topic_handler(topic["id"], ambiguous=False))
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", fake_router(model))
    monkeypatch.setattr(settings, "organization_auto_classify", True)
    version = tree(client, headers, kb["id"])["version"]

    # Two materials in the same library both get their own automatic task at the same version.
    job_a, _ = run_prepare(content_a, "proc-a")
    job_b, _ = run_prepare(content_b, "proc-b")
    assert job_a and job_b and job_a != job_b
    assert get_job(job_a).input_version == version
    assert get_job(job_b).input_version == version
    assert get_job(job_a).scope["dedup_key"] != get_job(job_b).scope["dedup_key"]

    # First task auto-applies and advances the tree version; second must not bypass version checks.
    asyncio.run(execute_organization_job(job_a))
    assert model.calls == 1
    assert {point["id"] for point in batch_from_prompt(model.prompts[0])} == {a1}
    assert get_job(job_a).status == "succeeded" and get_job(job_a).scope.get("applied") is True
    new_version = tree(client, headers, kb["id"])["version"]
    assert new_version != version
    structure_after_a = tree(client, headers, kb["id"])
    assert {item["point_id"] for item in structure_after_a["placements"]} == {a1}

    asyncio.run(execute_organization_job(job_b))
    assert model.calls == 1  # stale task fails before calling the model
    stale_b = get_job(job_b)
    assert stale_b.status == "failed"
    assert stale_b.error
    assert "proposal" not in stale_b.scope
    structure_after_stale = tree(client, headers, kb["id"])
    assert {item["point_id"] for item in structure_after_stale["placements"]} == {a1}
    assert b1 not in {item["point_id"] for item in structure_after_stale["placements"]}

    # Explicit retry at the new version creates a new task and processes B without losing A.
    retried_b, _ = run_prepare(content_b, "proc-b-retry")
    assert retried_b and retried_b != job_b
    assert get_job(retried_b).input_version == new_version
    asyncio.run(execute_organization_job(retried_b))
    assert model.calls == 2
    assert {point["id"] for point in batch_from_prompt(model.prompts[1])} == {b1}
    assert get_job(retried_b).status == "succeeded"
    assert get_job(retried_b).scope.get("applied") is True
    final_structure = tree(client, headers, kb["id"])
    assert {item["point_id"] for item in final_structure["placements"]} == {a1, b1}
    assert {node["id"] for node in final_structure["nodes"]} == {topic["id"]}


def test_manual_single_material_retry_validates_target_and_ignores_client_auto_apply(
    client, monkeypatch
):
    headers = register_and_login(client, "incremental-single-retry")
    kb = create_kb(client, headers, "单份重试库")
    other_kb = create_kb(client, headers, "别库")
    topic = add_topic(client, headers, kb["id"], "现有章节", 0)
    content_a, [a1] = seed_content(kb["id"], "有效资料A", [{"title": "A点", "content": "A正文"}])
    merged_content, _ = seed_content(
        kb["id"], "已合并资料", [{"title": "合并点", "content": "合并正文"}],
        merge_status="merged",
    )
    no_points_content, _ = seed_content(
        kb["id"], "无有效点资料",
        [{"title": "归档点", "content": "无有效点", "archived": True}],
    )
    empty_distilled_content, _ = seed_content(
        kb["id"], "空提纯资料",
        [{"title": "空正文点", "content": "无可用提纯输入"}],
        distilled="",
    )
    deleted_content, _ = seed_content(
        kb["id"], "将被删除资料", [{"title": "删除点", "content": "删除正文"}]
    )
    deleted = client.delete(f"/api/v1/contents/{deleted_content}", headers=headers)
    assert deleted.status_code == 200, deleted.text
    other_content, _ = seed_content(
        other_kb["id"], "跨库资料", [{"title": "跨库点", "content": "跨库正文"}]
    )
    version = tree(client, headers, kb["id"])["version"]
    queued = []

    async def queued_only(job_id):
        queued.append(str(job_id))

    monkeypatch.setattr(settings, "organization_task_backend", "background")
    monkeypatch.setattr("app.api.v1.organization.execute_organization_job", queued_only)
    jobs_before = len(list_jobs(kb["id"]))

    invalid_cases = [
        (str(uuid.uuid4()), "不存在"),
        (deleted_content, "已删除"),
        (merged_content, "已合并"),
        (no_points_content, "无有效点"),
        (empty_distilled_content, "空提纯正文"),
        (other_content, "跨库"),
    ]
    for index, (content_id, label) in enumerate(invalid_cases):
        response = client.post(
            f"/api/v1/organization/kb/{kb['id']}/jobs",
            headers=headers,
            json={
                "kind": "classify",
                "request_key": f"invalid-retry-{index}",
                "expected_version": version,
                "content_id": content_id,
            },
        )
        assert response.status_code == 422, (label, response.text)
        assert queued == []
        assert len(list_jobs(kb["id"])) == jobs_before

    stale = client.post(
        f"/api/v1/organization/kb/{kb['id']}/jobs",
        headers=headers,
        json={
            "kind": "classify",
            "request_key": "stale-single-retry",
            "expected_version": version - 1,
            "content_id": content_a,
        },
    )
    assert stale.status_code == 409, stale.text
    assert queued == []
    assert len(list_jobs(kb["id"])) == jobs_before

    # A client-supplied automatic flag is ignored: API retries stay manual with preview.
    accepted = client.post(
        f"/api/v1/organization/kb/{kb['id']}/jobs",
        headers=headers,
        json={
            "kind": "classify",
            "request_key": "valid-single-retry",
            "expected_version": version,
            "content_id": content_a,
            "automatic": True,
        },
    )
    assert accepted.status_code == 200, accepted.text
    job = accepted.json()["data"]
    assert job["scope"]["content_id"] == content_a
    assert job["scope"]["automatic"] is False
    assert queued == [job["id"]]
    assert len(list_jobs(kb["id"])) == jobs_before + 1

    model = ScriptedModel(make_topic_handler(topic["id"], ambiguous=False))
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", fake_router(model))
    asyncio.run(execute_organization_job(job["id"]))
    assert model.calls == 1
    assert {point["id"] for point in batch_from_prompt(model.prompts[0])} == {a1}
    finished = get_job(job["id"])
    assert finished.status == "succeeded"
    assert finished.scope.get("applied") is False
    accepted_job = client.post(
        f"/api/v1/organization/jobs/{job['id']}/accept", headers=headers
    )
    assert accepted_job.status_code == 200, accepted_job.text
    assert accepted_job.json()["data"]["scope"]["applied"] is True


def test_manual_retry_after_b_version_failure_sends_only_b_dedupes_and_accept_keeps_a(
    client, monkeypatch
):
    headers = register_and_login(client, "incremental-manual-retry-b")
    kb = create_kb(client, headers, "重试B库")
    topic = add_topic(client, headers, kb["id"], "现有章节", 0)
    content_a, [a1] = seed_content(kb["id"], "资料A", [{"title": "A点", "content": "A正文"}])
    content_b, [b1] = seed_content(kb["id"], "资料B", [{"title": "B点", "content": "B正文"}])
    model = ScriptedModel(make_topic_handler(topic["id"], ambiguous=False))
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", fake_router(model))
    monkeypatch.setattr(settings, "organization_auto_classify", True)
    monkeypatch.setattr(settings, "organization_task_backend", "background")

    job_a, _ = run_prepare(content_a, "proc-a")
    job_b, _ = run_prepare(content_b, "proc-b")
    asyncio.run(execute_organization_job(job_a))
    asyncio.run(execute_organization_job(job_b))
    assert model.calls == 1
    assert {point["id"] for point in batch_from_prompt(model.prompts[0])} == {a1}
    assert get_job(job_a).scope.get("applied") is True
    failed_b = get_job(job_b)
    assert failed_b.status == "failed"
    a_structure = tree(client, headers, kb["id"])
    assert {item["point_id"] for item in a_structure["placements"]} == {a1}
    a_placement = dict(a_structure["placements"][0])
    current_version = a_structure["version"]

    # Manual single-material retry via the real API route; client cannot enable auto apply.
    retry = client.post(
        f"/api/v1/organization/kb/{kb['id']}/jobs",
        headers=headers,
        json={
            "kind": "classify",
            "request_key": "manual-retry-b-1",
            "expected_version": current_version,
            "content_id": content_b,
            "automatic": True,
        },
    )
    assert retry.status_code == 200, retry.text
    retry_job = retry.json()["data"]
    assert retry_job["id"] != job_b
    assert retry_job["scope"]["content_id"] == content_b
    assert retry_job["scope"]["automatic"] is False
    assert model.calls == 2
    assert {point["id"] for point in batch_from_prompt(model.prompts[1])} == {b1}
    assert a1 not in model.prompts[1]
    after_retry = get_job(retry_job["id"])
    assert after_retry.status == "succeeded"
    assert after_retry.scope.get("applied") is False
    assert {item["point_id"] for item in after_retry.scope["proposal"]["placements"]} == {b1}

    # Repeating the retry before acceptance reuses the unprocessed suggestion; no second model call.
    duplicate = client.post(
        f"/api/v1/organization/kb/{kb['id']}/jobs",
        headers=headers,
        json={
            "kind": "classify",
            "request_key": "manual-retry-b-2",
            "expected_version": current_version,
            "content_id": content_b,
            "automatic": True,
        },
    )
    assert duplicate.status_code == 200, duplicate.text
    assert duplicate.json()["data"]["id"] == retry_job["id"]
    assert duplicate.json()["data"]["scope"]["automatic"] is False
    assert model.calls == 2
    assert len(list_jobs(kb["id"])) == 3

    accepted = client.post(
        f"/api/v1/organization/jobs/{retry_job['id']}/accept", headers=headers
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["data"]["scope"]["applied"] is True
    final_structure = tree(client, headers, kb["id"])
    assert {item["point_id"] for item in final_structure["placements"]} == {a1, b1}
    final_a = next(item for item in final_structure["placements"] if item["point_id"] == a1)
    assert final_a == a_placement
    assert {node["id"] for node in final_structure["nodes"]} == {topic["id"]}


def test_legacy_structure_jobs_without_dedup_key_still_execute_and_accept(client, monkeypatch):
    headers = register_and_login(client, "incremental-legacy")
    uid = user_id_of(client, headers)
    kb = create_kb(client, headers, "旧任务库")
    topic = add_topic(client, headers, kb["id"], "旧章节", 0)
    content_a, [a1] = seed_content(kb["id"], "旧资料A", [{"title": "旧A点", "content": "旧A正文"}])
    content_b, [b1] = seed_content(kb["id"], "旧资料B", [{"title": "旧B点", "content": "旧B正文"}])
    version = tree(client, headers, kb["id"])["version"]
    legacy_id = seed_legacy_job(uid, kb["id"], "legacy-auto", content_a, version)
    legacy = get_job(legacy_id)
    assert "dedup_key" not in legacy.scope

    # A new automatic trigger reuses a legacy in-flight task with matching scope/version.
    monkeypatch.setattr(settings, "organization_auto_classify", True)
    reused_id, reused_meta = run_prepare(content_a, "proc-legacy-dup")
    assert reused_id is None and reused_meta == legacy_id
    assert len(list_jobs(kb["id"])) == 1

    model = ScriptedModel(make_topic_handler(topic["id"], ambiguous=False))
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", fake_router(model))
    asyncio.run(execute_organization_job(legacy_id))
    assert model.calls == 1
    assert {point["id"] for point in batch_from_prompt(model.prompts[0])} == {a1}
    assert b1 not in model.prompts[0]
    finished = get_job(legacy_id)
    assert finished.status == "succeeded"
    assert finished.scope.get("applied") is True
    structure = tree(client, headers, kb["id"])
    placements = structure["placements"]
    assert {item["point_id"] for item in placements} == {a1}
    assert b1 not in {item["point_id"] for item in placements}

    # Old request keys still return the same legacy job without creating or dispatching a new one.
    queued = []

    async def queued_only(job_id):
        queued.append(str(job_id))

    monkeypatch.setattr(settings, "organization_task_backend", "background")
    monkeypatch.setattr("app.api.v1.organization.execute_organization_job", queued_only)
    response = client.post(
        f"/api/v1/organization/kb/{kb['id']}/jobs",
        headers=headers,
        json={
            "kind": "classify",
            "request_key": "legacy-auto",
            "expected_version": version,
            "content_id": content_a,
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["data"]["id"] == legacy_id
    assert queued == []
    assert len(list_jobs(kb["id"])) == 1
