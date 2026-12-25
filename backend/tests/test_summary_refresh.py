import asyncio
import io
import json
import uuid
from types import SimpleNamespace
from zipfile import ZipFile

from sqlalchemy import update

from app.core.config import settings
from app.core.database import async_session_factory
from app.models.content_item import ContentItem
from app.models.knowledge_base import KnowledgeBase
from app.models.knowledge_point import KnowledgePoint
from app.services.ai_service import AIService
from app.services.organization_job_service import execute_organization_job
from app.services.point_reconciliation_service import PointReconciliationService
from test_api_workflows import create_kb, register_and_login
from test_topics import tree


def new_topic(client, headers, kb_id, name, parent_id=None):
    response = client.post(
        f"/api/v1/organization/kb/{kb_id}/topics",
        headers=headers,
        json={
            "name": name,
            "parent_id": parent_id,
            "expected_version": tree(client, headers, kb_id)["version"],
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def place(client, headers, kb_id, point_id, topic_id, primary=True):
    response = client.post(
        f"/api/v1/organization/points/{point_id}/placement",
        headers=headers,
        json={
            "topic_id": topic_id,
            "is_primary": primary,
            "expected_version": tree(client, headers, kb_id)["version"],
        },
    )
    assert response.status_code == 200, response.text


def place_cross(client, headers, source_kb_id, target_kb_id, point_id, topic_id):
    response = client.post(
        f"/api/v1/organization/points/{point_id}/placement",
        headers=headers,
        json={
            "topic_id": topic_id,
            "is_primary": False,
            "expected_version": tree(client, headers, source_kb_id)["version"],
            "expected_target_version": tree(client, headers, target_kb_id)["version"],
        },
    )
    assert response.status_code == 200, response.text


def seed_material(kb_id, title, point_specs):
    async def run():
        async with async_session_factory() as db:
            content = ContentItem(
                kb_id=kb_id,
                title=title,
                source_type="text",
                original_text=f"{title}原始内容",
                distilled_text=" ".join(spec["content"] for spec in point_specs),
                status="processed",
            )
            db.add(content)
            await db.flush()
            points = []
            for spec in point_specs:
                point = KnowledgePoint(
                    kb_id=kb_id,
                    content_id=content.id,
                    title=spec["title"],
                    content=spec["content"],
                    importance=spec.get("importance", 0.5),
                )
                db.add(point)
                await db.flush()
                points.append(str(point.id))
            await db.commit()
            return str(content.id), points

    return asyncio.run(run())


def stale_ids(kb_tree):
    return {
        topic_id
        for topic_id, state in (kb_tree.get("summary_states") or {}).items()
        if state.get("needs_update") or state.get("dirty") or state.get("unavailable")
    }


class SummaryModel:
    def __init__(self, prefix="综述", cited="all"):
        self.prefix = prefix
        self.cited = cited
        self.calls = []

    async def complete(self, prompt, **kwargs):
        self.calls.append(prompt)
        batch = json.loads(prompt.split("\n", 1)[1])
        ids = [item["id"] for item in batch]
        cited = ids if self.cited == "all" else list(self.cited)
        cited = [point_id for point_id in cited if point_id in ids] or ids[:1]
        return SimpleNamespace(
            content=json.dumps(
                {
                    "body": f"{self.prefix}：{'、'.join(cited)}",
                    "cited_point_ids": cited,
                },
                ensure_ascii=False,
            )
        )


class ScriptedModel:
    def __init__(self, func):
        self.func = func
        self.calls = []

    async def complete(self, prompt, **kwargs):
        self.calls.append(prompt)
        return await self.func(prompt)


def use_model(monkeypatch, model):
    async def resolve(*args, **kwargs):
        return model

    monkeypatch.setattr(
        "app.services.organization_job_service.get_user_llm_router", resolve
    )
    return model


def queue_jobs(monkeypatch):
    monkeypatch.setattr(settings, "organization_task_backend", "background")

    async def queued_only(*args, **kwargs):
        return None

    monkeypatch.setattr("app.api.v1.organization.execute_organization_job", queued_only)


def post_job(client, headers, kb_id, kind, topic_id=None, request_key="request"):
    response = client.post(
        f"/api/v1/organization/kb/{kb_id}/jobs",
        headers=headers,
        json={
            "kind": kind,
            "request_key": request_key,
            "topic_id": topic_id,
            "expected_version": tree(client, headers, kb_id)["version"],
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def summarize(client, headers, monkeypatch, kb_id, topic_id, model):
    use_model(monkeypatch, model)
    job = post_job(
        client,
        headers,
        kb_id,
        "summary",
        topic_id,
        request_key=f"summary-{uuid.uuid4()}",
    )
    asyncio.run(execute_organization_job(job["id"]))
    finished = client.get(
        f"/api/v1/organization/jobs/{job['id']}", headers=headers
    ).json()["data"]
    assert finished["status"] == "succeeded", finished
    return finished


def test_summary_dependency_point_edit_only_marks_latest_on_subtree_and_ancestors(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-deps")
    kb = create_kb(client, headers)
    root = new_topic(client, headers, kb["id"], "根章节")
    first = new_topic(client, headers, kb["id"], "一级", root["id"])
    leaf = new_topic(client, headers, kb["id"], "二级", first["id"])
    sibling = new_topic(client, headers, kb["id"], "兄弟", root["id"])
    other = new_topic(client, headers, kb["id"], "无关根")
    _, [p_leaf] = seed_material(kb["id"], "资料A", [{"title": "叶子点", "content": "叶子内容"}])
    _, [p_sibling] = seed_material(kb["id"], "资料B", [{"title": "兄弟点", "content": "兄弟内容"}])
    _, [p_other] = seed_material(kb["id"], "资料C", [{"title": "无关点", "content": "无关内容"}])
    place(client, headers, kb["id"], p_leaf, leaf["id"])
    place(client, headers, kb["id"], p_sibling, sibling["id"])
    place(client, headers, kb["id"], p_other, other["id"])
    model = SummaryModel()
    for topic in (root, first, leaf, sibling, other):
        summarize(client, headers, monkeypatch, kb["id"], topic["id"], model)
    # Add a second version for the leaf so only its latest summary may count.
    summarize(client, headers, monkeypatch, kb["id"], leaf["id"], model)
    current = tree(client, headers, kb["id"])
    assert stale_ids(current) == set()
    assert current["summary_states"][leaf["id"]]["version"] == 2

    edited = client.patch(
        f"/api/v1/points/{p_leaf}",
        headers=headers,
        json={"content": "叶子内容已编辑", "tags": ["编辑"], "expected_version": 0},
    )
    assert edited.status_code == 200, edited.text
    current = tree(client, headers, kb["id"])
    assert stale_ids(current) == {leaf["id"], first["id"], root["id"]}
    assert current["summary_states"][leaf["id"]]["version"] == 2
    assert current["summary_states"][leaf["id"]]["dirty"] is True
    assert current["summary_states"][sibling["id"]]["dirty"] is False
    assert current["summary_states"][other["id"]]["dirty"] is False
    leaf_history = client.get(
        f"/api/v1/organization/topics/{leaf['id']}/summaries", headers=headers
    ).json()["data"]
    assert leaf_history["total"] == 2
    # Historical versions are retained and are not what the latest-only count uses.
    assert leaf_history["versions"][0]["version"] == 2 and leaf_history["versions"][0]["dirty"]
    assert leaf_history["versions"][1]["version"] == 1
    assert leaf_history["versions"][1]["body"]

    # A chapter rename/protection change is not part of the model input.
    renamed = client.patch(
        f"/api/v1/organization/topics/{sibling['id']}",
        headers=headers,
        json={"name": "兄弟改名", "protected": False, "expected_version": current["version"]},
    )
    assert renamed.status_code == 200, renamed.text
    assert stale_ids(tree(client, headers, kb["id"])) == {
        leaf["id"], first["id"], root["id"]
    }


def test_summary_dependency_archive_reprocess_delete_and_source_redaction(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-redact")
    kb = create_kb(client, headers)
    root = new_topic(client, headers, kb["id"], "根")
    keep = new_topic(client, headers, kb["id"], "保留章", root["id"])
    other = new_topic(client, headers, kb["id"], "无关章")
    content_id, [point_id] = seed_material(
        kb["id"], "重处理资料", [{"title": "SECRET_OLD_POINT_TITLE", "content": "旧内容"}]
    )
    _, [other_point] = seed_material(kb["id"], "无关资料", [{"title": "无关点", "content": "无关"}])
    place(client, headers, kb["id"], point_id, keep["id"])
    place(client, headers, kb["id"], other_point, other["id"])
    secret_model = SummaryModel(prefix="SECRET_SUMMARY_BODY")
    summarize(client, headers, monkeypatch, kb["id"], keep["id"], secret_model)
    summarize(client, headers, monkeypatch, kb["id"], root["id"], secret_model)
    summarize(client, headers, monkeypatch, kb["id"], other["id"], SummaryModel(prefix="UNRELATED_BODY"))
    current = tree(client, headers, kb["id"])
    assert stale_ids(current) == set()
    old_summary = client.get(
        f"/api/v1/organization/topics/{keep['id']}", headers=headers
    ).json()["data"]["summary"]
    assert "SECRET_SUMMARY_BODY" in old_summary["body"]
    # Reading detail, tree, history, and exporting never calls the model.
    before_calls = len(secret_model.calls)

    async def reprocess_archive_old():
        async with async_session_factory() as db:
            item = await db.get(ContentItem, content_id)
            await PointReconciliationService(db).reconcile(
                item, [{"title": "NEW_POINT_TITLE", "content": "新内容"}]
            )
            await db.commit()

    asyncio.run(reprocess_archive_old())
    current = tree(client, headers, kb["id"])
    assert stale_ids(current) == {keep["id"], root["id"]}
    assert current["summary_states"][other["id"]]["dirty"] is False
    assert current["summary_states"][keep["id"]]["unavailable"] is True
    assert len(secret_model.calls) == before_calls

    detail = client.get(
        f"/api/v1/organization/topics/{keep['id']}", headers=headers
    ).json()["data"]
    assert detail["summary"]["unavailable"] is True
    assert detail["summary"]["body"] == ""
    assert detail["summary"]["sources"] == []
    history = client.get(
        f"/api/v1/organization/topics/{keep['id']}/summaries", headers=headers
    ).json()["data"]
    assert history["versions"][0]["unavailable"] is True
    assert history["versions"][0]["body"] == ""
    assert history["versions"][0]["sources"] == []

    for export_format in ("json", "markdown"):
        exported = client.post(
            "/api/v1/exports",
            headers=headers,
            json={"kb_ids": [kb["id"]], "format": export_format},
        )
        assert exported.status_code == 200, exported.text
        with ZipFile(io.BytesIO(exported.content)) as archive:
            data = json.loads(archive.read(f"{kb['id']}/knowledge.json"))
            invalid_summaries = [
                summary
                for summary in data["summaries"]
                if summary["topic_id"] in {keep["id"], root["id"]}
            ]
            assert invalid_summaries and all(
                summary["body"] == "" and summary["sources"] == []
                for summary in invalid_summaries
            )
            if export_format == "markdown":
                markdown = archive.read(f"{kb['id']}/knowledge.md").decode("utf-8")
                assert "SECRET_SUMMARY_BODY" not in markdown
                assert "SECRET_OLD_POINT_TITLE" not in markdown
    historical = client.post(
        "/api/v1/exports",
        headers=headers,
        json={"kb_ids": [kb["id"]], "format": "json", "include_history": True},
    )
    assert historical.status_code == 200, historical.text
    with ZipFile(io.BytesIO(historical.content)) as archive:
        data = json.loads(archive.read(f"{kb['id']}/knowledge.json"))
        invalid_summaries = [
            summary
            for summary in data["summaries"]
            if summary["topic_id"] in {keep["id"], root["id"]}
        ]
        assert invalid_summaries and all(
            summary["body"] == "" and summary["sources"] == []
            for summary in invalid_summaries
        )
    full = client.post(
        "/api/v1/exports",
        headers=headers,
        json={"kb_ids": [kb["id"]], "format": "full_notes", "include_summaries": True},
    )
    assert full.status_code == 200, full.text
    with ZipFile(io.BytesIO(full.content)) as archive:
        note = archive.read(f"{kb['id']}/knowledge.md").decode("utf-8")
        assert "SECRET_SUMMARY_BODY" not in note
        assert "SECRET_OLD_POINT_TITLE" not in note

    # Deleting a material in its own library marks only its chapter and
    # ancestors; the deleted source must not leak through its old summary.
    delete_kb = create_kb(client, headers, "删除资料库")
    delete_root = new_topic(client, headers, delete_kb["id"], "删除根")
    delete_topic = new_topic(client, headers, delete_kb["id"], "待删章节", delete_root["id"])
    delete_other = new_topic(client, headers, delete_kb["id"], "待删无关")
    delete_content_id, [delete_point] = seed_material(
        delete_kb["id"], "待删资料", [{"title": "DELETE_LEAK_POINT", "content": "待删"}]
    )
    _, [delete_other_point] = seed_material(
        delete_kb["id"], "待删无关资料", [{"title": "保留点", "content": "保留"}]
    )
    place(client, headers, delete_kb["id"], delete_point, delete_topic["id"])
    place(client, headers, delete_kb["id"], delete_other_point, delete_other["id"])
    delete_model = SummaryModel(prefix="DELETE_LEAK_BODY")
    summarize(client, headers, monkeypatch, delete_kb["id"], delete_topic["id"], delete_model)
    summarize(client, headers, monkeypatch, delete_kb["id"], delete_root["id"], delete_model)
    summarize(client, headers, monkeypatch, delete_kb["id"], delete_other["id"], SummaryModel(prefix="KEEP_BODY"))
    removed = client.delete(f"/api/v1/contents/{delete_content_id}", headers=headers)
    assert removed.status_code == 200, removed.text
    after_delete = tree(client, headers, delete_kb["id"])
    assert stale_ids(after_delete) == {delete_topic["id"], delete_root["id"]}
    assert after_delete["summary_states"][delete_other["id"]]["dirty"] is False
    deleted_summary = client.get(
        f"/api/v1/organization/topics/{delete_topic['id']}", headers=headers
    ).json()["data"]["summary"]
    assert deleted_summary["unavailable"] is True
    assert deleted_summary["body"] == ""
    assert deleted_summary["sources"] == []


def test_summary_dependency_chapter_move_merge_and_point_move(client, monkeypatch):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-move")
    kb = create_kb(client, headers)
    left_root = new_topic(client, headers, kb["id"], "左根")
    right_root = new_topic(client, headers, kb["id"], "右根")
    branch = new_topic(client, headers, kb["id"], "移动分支", left_root["id"])
    leaf = new_topic(client, headers, kb["id"], "移动叶子", branch["id"])
    target = new_topic(client, headers, kb["id"], "右子章", right_root["id"])
    unrelated = new_topic(client, headers, kb["id"], "无关")
    _, [p_leaf] = seed_material(kb["id"], "左资料", [{"title": "叶子点", "content": "左"}])
    _, [p_left] = seed_material(kb["id"], "左根资料", [{"title": "左根点", "content": "左根"}])
    _, [p_target] = seed_material(kb["id"], "右资料", [{"title": "右点", "content": "右"}])
    _, [p_unrelated] = seed_material(kb["id"], "无关资料", [{"title": "无关点", "content": "无关"}])
    place(client, headers, kb["id"], p_leaf, leaf["id"])
    place(client, headers, kb["id"], p_left, left_root["id"])
    place(client, headers, kb["id"], p_target, target["id"])
    place(client, headers, kb["id"], p_unrelated, unrelated["id"])
    model = SummaryModel()
    for topic in (left_root, right_root, branch, leaf, target, unrelated):
        summarize(client, headers, monkeypatch, kb["id"], topic["id"], model)

    # Moving a chapter changes the old and new parent subtrees only; the moved
    # chapter's own subtree input is unchanged.
    moved = client.patch(
        f"/api/v1/organization/topics/{branch['id']}",
        headers=headers,
        json={"parent_id": right_root["id"], "expected_version": tree(client, headers, kb["id"])["version"]},
    )
    assert moved.status_code == 200, moved.text
    current = tree(client, headers, kb["id"])
    assert stale_ids(current) == {left_root["id"], right_root["id"]}
    assert current["summary_states"][branch["id"]]["dirty"] is False
    assert current["summary_states"][leaf["id"]]["dirty"] is False
    assert current["summary_states"][target["id"]]["dirty"] is False
    assert current["summary_states"][unrelated["id"]]["dirty"] is False

    # Merging a sibling chapter into another moves its points inside the common
    # parent: only the target's unique input changes; common ancestor stays clean.
    for topic in (left_root, right_root):
        summarize(client, headers, monkeypatch, kb["id"], topic["id"], SummaryModel())
    merged = client.post(
        f"/api/v1/organization/topics/{target['id']}/merge",
        headers=headers,
        json={
            "target_id": branch["id"],
            "expected_version": tree(client, headers, kb["id"])["version"],
        },
    )
    assert merged.status_code == 200, merged.text
    after_merge = tree(client, headers, kb["id"])
    assert target["id"] not in {node["id"] for node in after_merge["nodes"]}
    assert target["id"] not in (after_merge.get("summary_states") or {})
    assert stale_ids(after_merge) == {branch["id"]}
    assert after_merge["summary_states"][right_root["id"]]["dirty"] is False
    assert after_merge["summary_states"][unrelated["id"]]["dirty"] is False

    # Moving a point's primary position keeps the old confirmed relation, so only
    # the newly reached target chapter changes its model input.
    move_kb = create_kb(client, headers, "移动知识点库")
    before = new_topic(client, headers, move_kb["id"], "移动前")
    after = new_topic(client, headers, move_kb["id"], "移动后")
    untouched = new_topic(client, headers, move_kb["id"], "未涉及")
    _, [moving] = seed_material(move_kb["id"], "移动资料", [{"title": "移动点", "content": "移动"}])
    _, [after_point] = seed_material(move_kb["id"], "目标资料", [{"title": "目标点", "content": "目标"}])
    _, [untouched_point] = seed_material(move_kb["id"], "未涉及资料", [{"title": "未涉及点", "content": "未涉及"}])
    place(client, headers, move_kb["id"], moving, before["id"])
    place(client, headers, move_kb["id"], after_point, after["id"])
    place(client, headers, move_kb["id"], untouched_point, untouched["id"])
    for topic in (before, after, untouched):
        summarize(client, headers, monkeypatch, move_kb["id"], topic["id"], SummaryModel())
    moved_point = client.post(
        f"/api/v1/organization/points/{moving}/placement",
        headers=headers,
        json={
            "topic_id": after["id"],
            "is_primary": True,
            "expected_version": tree(client, headers, move_kb["id"])["version"],
        },
    )
    assert moved_point.status_code == 200, moved_point.text
    after_move = tree(client, headers, move_kb["id"])
    assert stale_ids(after_move) == {after["id"]}
    assert after_move["summary_states"][before["id"]]["dirty"] is False
    assert after_move["summary_states"][untouched["id"]]["dirty"] is False


def test_summary_dependency_cross_library_link_and_edit_target_ancestors(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-cross")
    source_kb = create_kb(client, headers, "来源库")
    target_kb = create_kb(client, headers, "目标库")
    source_topic = new_topic(client, headers, source_kb["id"], "来源章节")
    source_unrelated = new_topic(client, headers, source_kb["id"], "来源无关")
    target_root = new_topic(client, headers, target_kb["id"], "目标根")
    target_child = new_topic(client, headers, target_kb["id"], "目标子章", target_root["id"])
    target_unrelated = new_topic(client, headers, target_kb["id"], "目标无关")
    _, [source_point] = seed_material(
        source_kb["id"], "来源资料", [{"title": "跨库点", "content": "跨库内容"}]
    )
    _, [source_unrelated_point] = seed_material(
        source_kb["id"], "来源无关资料", [{"title": "来源无关点", "content": "无关"}]
    )
    _, [target_point] = seed_material(
        target_kb["id"], "目标资料", [{"title": "目标点", "content": "目标内容"}]
    )
    _, [unrelated_point] = seed_material(
        target_kb["id"], "目标无关资料", [{"title": "目标无关点", "content": "无关"}]
    )
    place(client, headers, source_kb["id"], source_point, source_topic["id"])
    place(client, headers, source_kb["id"], source_unrelated_point, source_unrelated["id"])
    place(client, headers, target_kb["id"], target_point, target_child["id"])
    place(client, headers, target_kb["id"], unrelated_point, target_unrelated["id"])
    model = SummaryModel()
    for kb_id, topic in (
        (source_kb["id"], source_topic),
        (source_kb["id"], source_unrelated),
        (target_kb["id"], target_root),
        (target_kb["id"], target_child),
        (target_kb["id"], target_unrelated),
    ):
        summarize(client, headers, monkeypatch, kb_id, topic["id"], model)
    assert all(not stale_ids(tree(client, headers, kb_id)) for kb_id in (source_kb["id"], target_kb["id"]))

    place_cross(
        client,
        headers,
        source_kb["id"],
        target_kb["id"],
        source_point,
        target_child["id"],
    )
    target_tree = tree(client, headers, target_kb["id"])
    assert stale_ids(target_tree) == {target_child["id"], target_root["id"]}
    assert target_tree["summary_states"][target_unrelated["id"]]["dirty"] is False
    # Linking adds a target dependency without marking source chapters dirty.
    assert stale_ids(tree(client, headers, source_kb["id"])) == set()

    # Editing the source point now affects both its source chapter and the
    # cross-library target chapter plus target ancestors.
    edited = client.patch(
        f"/api/v1/points/{source_point}",
        headers=headers,
        json={"content": "跨库内容已编辑", "expected_version": 0},
    )
    assert edited.status_code == 200, edited.text
    assert stale_ids(tree(client, headers, source_kb["id"])) == {source_topic["id"]}
    assert stale_ids(tree(client, headers, target_kb["id"])) == {
        target_child["id"],
        target_root["id"],
    }
    assert tree(client, headers, target_kb["id"])["summary_states"][target_unrelated["id"]]["dirty"] is False


def test_summary_dependency_latest_only_and_valid_history_survives_deleted_newer_source(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-history")
    kb = create_kb(client, headers)
    topic = new_topic(client, headers, kb["id"], "章节")
    content1, [p1] = seed_material(kb["id"], "资料1", [{"title": "点1", "content": "内容1"}])
    place(client, headers, kb["id"], p1, topic["id"])
    # Version 1 cites only p1.
    summarize(client, headers, monkeypatch, kb["id"], topic["id"], SummaryModel(prefix="V1", cited=[p1]))
    content2, [p2] = seed_material(kb["id"], "资料2", [{"title": "点2", "content": "内容2"}])
    place(client, headers, kb["id"], p2, topic["id"])
    # Version 2 cites only p2.
    summarize(client, headers, monkeypatch, kb["id"], topic["id"], SummaryModel(prefix="V2", cited=[p2]))
    detail = client.get(f"/api/v1/organization/topics/{topic['id']}", headers=headers).json()["data"]
    assert detail["summary"]["version"] == 2
    assert detail["summary"]["body"].startswith("V2")
    assert [source["point_id"] for source in detail["summary"]["sources"]] == [p2]

    removed = client.delete(f"/api/v1/contents/{content2}", headers=headers)
    assert removed.status_code == 200, removed.text
    current = tree(client, headers, kb["id"])
    assert stale_ids(current) == {topic["id"]}
    assert current["summary_states"][topic["id"]]["unavailable"] is True
    detail = client.get(f"/api/v1/organization/topics/{topic['id']}", headers=headers).json()["data"]
    assert detail["summary"]["unavailable"] is True and not detail["summary"]["body"]
    history = client.get(
        f"/api/v1/organization/topics/{topic['id']}/summaries", headers=headers
    ).json()["data"]
    assert history["total"] == 2
    # Newer invalid history version is masked; older valid history stays traceable.
    assert history["versions"][0]["version"] == 2 and history["versions"][0]["unavailable"]
    assert not history["versions"][0]["body"] and not history["versions"][0]["sources"]
    assert history["versions"][1]["version"] == 1 and not history["versions"][1]["unavailable"]
    assert history["versions"][1]["body"].startswith("V1")
    assert [source["point_id"] for source in history["versions"][1]["sources"]] == [p1]
    exported = client.post(
        "/api/v1/exports",
        headers=headers,
        json={"kb_ids": [kb["id"]], "format": "json", "include_history": True},
    )
    assert exported.status_code == 200, exported.text
    with ZipFile(io.BytesIO(exported.content)) as archive:
        data = json.loads(archive.read(f"{kb['id']}/knowledge.json"))
        versions = {item["version"]: item for item in data["summaries"]}
        assert versions[2]["unavailable"] and not versions[2]["body"] and not versions[2]["sources"]
        assert not versions[1]["unavailable"] and versions[1]["body"].startswith("V1")

    # Generating a new summary supersedes the stale latest; historical flags do
    # not affect the latest-only tree state count.
    summarize(client, headers, monkeypatch, kb["id"], topic["id"], SummaryModel(prefix="V3", cited=[p1]))
    current = tree(client, headers, kb["id"])
    assert stale_ids(current) == set()
    assert current["summary_states"][topic["id"]]["version"] == 3


def test_summary_jobs_are_explicit_deduped_in_flight_retryable_and_version_checked(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-jobs")
    kb = create_kb(client, headers)
    topic = new_topic(client, headers, kb["id"], "任务章节")
    other = new_topic(client, headers, kb["id"], "其他章节")
    content, [point_id] = seed_material(kb["id"], "任务资料", [{"title": "任务点", "content": "任务内容"}])
    place(client, headers, kb["id"], point_id, topic["id"])
    model = use_model(monkeypatch, SummaryModel(prefix="JOB"))

    first = post_job(client, headers, kb["id"], "summary", topic["id"], "summary-key-1")
    duplicate = post_job(client, headers, kb["id"], "summary", topic["id"], "summary-key-2")
    assert duplicate["id"] == first["id"]
    assert first["status"] == "pending"
    assert len(model.calls) == 0
    asyncio.run(execute_organization_job(first["id"]))
    assert len(model.calls) == 1
    # The model input only includes the selected chapter subtree.
    batch = json.loads(model.calls[0].split("\n", 1)[1])
    assert [item["id"] for item in batch] == [point_id]
    detail = client.get(f"/api/v1/organization/topics/{topic['id']}", headers=headers).json()["data"]
    assert detail["summary"]["version"] == 1
    # Read-only endpoints and history do not call the model.
    client.get(f"/api/v1/organization/kb/{kb['id']}/tree", headers=headers)
    client.get(f"/api/v1/organization/topics/{topic['id']}", headers=headers)
    client.get(f"/api/v1/organization/topics/{topic['id']}/summaries", headers=headers)
    client.get(f"/api/v1/organization/topics/{other['id']}", headers=headers)
    assert len(model.calls) == 1

    # Explicit update after completion creates a new task and new summary version.
    second = post_job(client, headers, kb["id"], "summary", topic["id"], "summary-key-3")
    assert second["id"] != first["id"]
    asyncio.run(execute_organization_job(second["id"]))
    assert len(model.calls) == 2
    detail = client.get(f"/api/v1/organization/topics/{topic['id']}", headers=headers).json()["data"]
    assert detail["summary"]["version"] == 2
    history = client.get(
        f"/api/v1/organization/topics/{topic['id']}/summaries", headers=headers
    ).json()["data"]
    assert [version["version"] for version in history["versions"]] == [2, 1]
    assert all(version["body"] for version in history["versions"])

    # Failure keeps the old summary; failed tasks are not reused, explicit retry works.
    async def fail(prompt):
        raise ConnectionError("private provider error")

    broken = use_model(monkeypatch, ScriptedModel(fail))
    failed_job = post_job(client, headers, kb["id"], "summary", topic["id"], "summary-key-fail")
    asyncio.run(execute_organization_job(failed_job["id"]))
    failed = client.get(f"/api/v1/organization/jobs/{failed_job['id']}", headers=headers).json()["data"]
    assert failed["status"] == "failed"
    assert len(broken.calls) == 1
    unchanged = client.get(f"/api/v1/organization/topics/{topic['id']}", headers=headers).json()["data"]
    assert unchanged["summary"]["version"] == 2
    retry_model = use_model(monkeypatch, SummaryModel(prefix="RETRY"))
    retried = post_job(client, headers, kb["id"], "summary", topic["id"], "summary-key-retry")
    assert retried["id"] != failed_job["id"]
    assert len(retry_model.calls) == 0
    asyncio.run(execute_organization_job(retried["id"]))
    assert len(retry_model.calls) == 1
    detail = client.get(f"/api/v1/organization/topics/{topic['id']}", headers=headers).json()["data"]
    assert detail["summary"]["version"] == 3
    assert detail["summary"]["body"].startswith("RETRY")

    # A result whose input version changed during the model call is discarded.
    async def mutate_and_succeed(prompt):
        async with async_session_factory() as db:
            await db.execute(
                update(KnowledgeBase)
                .where(KnowledgeBase.id == kb["id"])
                .values(tree_version=KnowledgeBase.tree_version + 1)
            )
            await db.commit()
        return SimpleNamespace(
            content=json.dumps({"body": "STALE_BODY", "cited_point_ids": [point_id]})
        )

    stale_model = use_model(monkeypatch, ScriptedModel(mutate_and_succeed))
    stale_job = post_job(client, headers, kb["id"], "summary", topic["id"], "summary-key-stale")
    asyncio.run(execute_organization_job(stale_job["id"]))
    stale_finished = client.get(
        f"/api/v1/organization/jobs/{stale_job['id']}", headers=headers
    ).json()["data"]
    assert stale_finished["status"] == "failed"
    assert len(stale_model.calls) == 1
    latest = client.get(
        f"/api/v1/organization/topics/{topic['id']}", headers=headers
    ).json()["data"]["summary"]
    assert latest["version"] == 3
    assert "STALE_BODY" not in latest["body"]
    history = client.get(
        f"/api/v1/organization/topics/{topic['id']}/summaries", headers=headers
    ).json()["data"]
    assert history["total"] == 3

    # Ownership check remains in place.
    outsider = register_and_login(client, "summary-jobs-outsider")
    forbidden = client.post(
        f"/api/v1/organization/kb/{kb['id']}/jobs",
        headers=outsider,
        json={
            "kind": "summary",
            "request_key": "summary-outsider",
            "topic_id": topic["id"],
            "expected_version": 0,
        },
    )
    assert forbidden.status_code in (403, 404)


def test_summary_dependency_merged_materials_mark_source_and_target_chapters(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-material-merge")
    kb = create_kb(client, headers)
    target_topic = new_topic(client, headers, kb["id"], "目标章")
    source_topic = new_topic(client, headers, kb["id"], "来源章")
    unrelated = new_topic(client, headers, kb["id"], "无关章")
    target_content, [target_point] = seed_material(
        kb["id"], "目标资料", [{"title": "目标旧点", "content": "目标旧内容"}]
    )
    source_content, [source_point] = seed_material(
        kb["id"], "来源资料", [{"title": "来源旧点", "content": "来源旧内容"}]
    )
    _, [unrelated_point] = seed_material(
        kb["id"], "无关资料", [{"title": "无关点", "content": "无关内容"}]
    )
    place(client, headers, kb["id"], target_point, target_topic["id"])
    place(client, headers, kb["id"], source_point, source_topic["id"])
    place(client, headers, kb["id"], unrelated_point, unrelated["id"])
    model = SummaryModel(prefix="MERGE_OLD")
    for topic in (target_topic, source_topic, unrelated):
        summarize(client, headers, monkeypatch, kb["id"], topic["id"], model)
    assert stale_ids(tree(client, headers, kb["id"])) == set()

    async def fake_merge(self, contents):
        return "\n".join(contents)

    async def fake_summary(self, text, style="medium", fields=None):
        return {"summary": "合并摘要"}

    async def fake_extract(self, text):
        return [
            {
                "title": "合并新点",
                "content": "合并新内容",
                "category": "合并",
                "importance": 0.7,
            }
        ]

    monkeypatch.setattr(AIService, "merge", fake_merge)
    monkeypatch.setattr(AIService, "summarize", fake_summary)
    monkeypatch.setattr(AIService, "extract_knowledge_points", fake_extract)
    merged = client.post(
        "/api/v1/merge",
        headers=headers,
        json={"target_id": target_content, "source_ids": [source_content]},
    )
    assert merged.status_code == 200, merged.text
    after_merge = tree(client, headers, kb["id"])
    assert stale_ids(after_merge) == {target_topic["id"], source_topic["id"]}
    assert after_merge["summary_states"][unrelated["id"]]["dirty"] is False
    for topic in (target_topic, source_topic):
        detail = client.get(
            f"/api/v1/organization/topics/{topic['id']}", headers=headers
        ).json()["data"]
        assert detail["summary"]["unavailable"] is True
        assert detail["summary"]["body"] == "" and detail["summary"]["sources"] == []
    unrelated_detail = client.get(
        f"/api/v1/organization/topics/{unrelated['id']}", headers=headers
    ).json()["data"]
    assert unrelated_detail["summary"]["unavailable"] is False
    assert unrelated_detail["summary"]["body"].startswith("MERGE_OLD")


def test_structure_proposal_publish_marks_only_target_subtree_ancestors(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-publish")
    kb = create_kb(client, headers)
    root = new_topic(client, headers, kb["id"], "根")
    target = new_topic(client, headers, kb["id"], "目标章", root["id"])
    unrelated = new_topic(client, headers, kb["id"], "无关章")
    _, [p_target] = seed_material(kb["id"], "目标资料", [{"title": "目标点", "content": "目标"}])
    _, [p_unrelated] = seed_material(kb["id"], "无关资料", [{"title": "无关点", "content": "无关"}])
    place(client, headers, kb["id"], p_target, target["id"])
    place(client, headers, kb["id"], p_unrelated, unrelated["id"])
    for topic in (root, target, unrelated):
        summarize(client, headers, monkeypatch, kb["id"], topic["id"], SummaryModel())
    assert stale_ids(tree(client, headers, kb["id"])) == set()
    _, [p_new] = seed_material(kb["id"], "新资料", [{"title": "新点", "content": "新内容"}])

    async def proposal(prompt):
        return SimpleNamespace(
            content=json.dumps(
                {
                    "nodes": [],
                    "placements": [
                        {
                            "point_id": p_new,
                            "topic_key": target["id"],
                            "primary": True,
                            "ambiguous": False,
                            "confidence": 0.9,
                            "reason": "匹配目标章",
                        }
                    ],
                }
            )
        )

    use_model(monkeypatch, ScriptedModel(proposal))
    job = post_job(client, headers, kb["id"], "classify", None, "publish-classify")
    asyncio.run(execute_organization_job(job["id"]))
    finished = client.get(
        f"/api/v1/organization/jobs/{job['id']}", headers=headers
    ).json()["data"]
    assert finished["status"] == "succeeded" and finished["scope"]["proposal"]
    accepted = client.post(
        f"/api/v1/organization/jobs/{job['id']}/accept", headers=headers
    )
    assert accepted.status_code == 200, accepted.text
    current = tree(client, headers, kb["id"])
    assert stale_ids(current) == {target["id"], root["id"]}
    assert current["summary_states"][unrelated["id"]]["dirty"] is False


def test_deleting_library_marks_only_surviving_cross_linked_chapters(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-kb-delete")
    source_kb = create_kb(client, headers, "来源库")
    target_kb = create_kb(client, headers, "目标库")
    source_topic = new_topic(client, headers, source_kb["id"], "来源章")
    target_root = new_topic(client, headers, target_kb["id"], "目标根")
    target_child = new_topic(client, headers, target_kb["id"], "目标子章", target_root["id"])
    target_unrelated = new_topic(client, headers, target_kb["id"], "目标无关")
    _, [source_point] = seed_material(
        source_kb["id"], "来源资料", [{"title": "跨库点", "content": "跨库内容"}]
    )
    _, [target_point] = seed_material(
        target_kb["id"], "目标资料", [{"title": "目标点", "content": "目标内容"}]
    )
    _, [unrelated_point] = seed_material(
        target_kb["id"], "无关资料", [{"title": "无关点", "content": "无关内容"}]
    )
    place(client, headers, source_kb["id"], source_point, source_topic["id"])
    place(client, headers, target_kb["id"], target_point, target_child["id"])
    place(client, headers, target_kb["id"], unrelated_point, target_unrelated["id"])
    place_cross(
        client,
        headers,
        source_kb["id"],
        target_kb["id"],
        source_point,
        target_child["id"],
    )
    model = SummaryModel()
    for kb_id, topic in (
        (source_kb["id"], source_topic),
        (target_kb["id"], target_root),
        (target_kb["id"], target_child),
        (target_kb["id"], target_unrelated),
    ):
        summarize(client, headers, monkeypatch, kb_id, topic["id"], model)
    assert all(
        not stale_ids(tree(client, headers, kb_id))
        for kb_id in (source_kb["id"], target_kb["id"])
    )
    removed = client.delete(f"/api/v1/kb/{source_kb['id']}", headers=headers)
    assert removed.status_code == 200, removed.text
    current = tree(client, headers, target_kb["id"])
    assert stale_ids(current) == {target_child["id"], target_root["id"]}
    assert current["summary_states"][target_unrelated["id"]]["dirty"] is False
    for topic in (target_child, target_root):
        detail = client.get(
            f"/api/v1/organization/topics/{topic['id']}", headers=headers
        ).json()["data"]
        assert detail["summary"]["unavailable"] is True
        assert detail["summary"]["body"] == "" and detail["summary"]["sources"] == []


def test_chapter_move_does_not_dirty_common_ancestor_with_unchanged_input(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-common-ancestor")
    kb = create_kb(client, headers)
    root = new_topic(client, headers, kb["id"], "共同根")
    old_parent = new_topic(client, headers, kb["id"], "旧父", root["id"])
    moving = new_topic(client, headers, kb["id"], "移动子章", old_parent["id"])
    new_parent = new_topic(client, headers, kb["id"], "新父", root["id"])
    unrelated = new_topic(client, headers, kb["id"], "无关根")
    _, [p_old] = seed_material(kb["id"], "旧父资料", [{"title": "旧父点", "content": "旧父"}])
    _, [p_moving] = seed_material(kb["id"], "移动资料", [{"title": "移动点", "content": "移动"}])
    _, [p_new] = seed_material(kb["id"], "新父资料", [{"title": "新父点", "content": "新父"}])
    _, [p_unrelated] = seed_material(kb["id"], "无关资料", [{"title": "无关点", "content": "无关"}])
    place(client, headers, kb["id"], p_old, old_parent["id"])
    place(client, headers, kb["id"], p_moving, moving["id"])
    place(client, headers, kb["id"], p_new, new_parent["id"])
    place(client, headers, kb["id"], p_unrelated, unrelated["id"])
    model = SummaryModel()
    for topic in (root, old_parent, moving, new_parent, unrelated):
        summarize(client, headers, monkeypatch, kb["id"], topic["id"], model)
    # Build a second root summary version so history must remain intact.
    summarize(client, headers, monkeypatch, kb["id"], root["id"], SummaryModel())
    before_root_history = client.get(
        f"/api/v1/organization/topics/{root['id']}/summaries", headers=headers
    ).json()["data"]
    assert before_root_history["total"] == 2
    assert stale_ids(tree(client, headers, kb["id"])) == set()

    moved = client.patch(
        f"/api/v1/organization/topics/{moving['id']}",
        headers=headers,
        json={
            "parent_id": new_parent["id"],
            "expected_version": tree(client, headers, kb["id"])["version"],
        },
    )
    assert moved.status_code == 200, moved.text
    current = tree(client, headers, kb["id"])
    # Root contains exactly the same unique point set before and after the move,
    # and so does the moved chapter's own subtree.
    assert stale_ids(current) == {old_parent["id"], new_parent["id"]}
    assert current["summary_states"][root["id"]]["dirty"] is False
    assert current["summary_states"][moving["id"]]["dirty"] is False
    assert current["summary_states"][unrelated["id"]]["dirty"] is False
    after_root_history = client.get(
        f"/api/v1/organization/topics/{root['id']}/summaries", headers=headers
    ).json()["data"]
    assert after_root_history["total"] == 2
    assert [item["version"] for item in after_root_history["versions"]] == [2, 1]
    assert [item["body"] for item in after_root_history["versions"]] == [
        item["body"] for item in before_root_history["versions"]
    ]


def test_primary_point_move_keeping_old_link_marks_only_new_target_branch(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-primary-move")
    kb = create_kb(client, headers)
    root = new_topic(client, headers, kb["id"], "根")
    new_parent = new_topic(client, headers, kb["id"], "当前父章", root["id"])
    moving = new_topic(client, headers, kb["id"], "当前子章", new_parent["id"])
    old_parent = new_topic(client, headers, kb["id"], "目标父章", root["id"])
    unrelated = new_topic(client, headers, kb["id"], "无关根")
    _, [p_old] = seed_material(kb["id"], "目标父资料", [{"title": "目标父点", "content": "目标父"}])
    _, [p_move] = seed_material(kb["id"], "移动资料", [{"title": "移动点", "content": "移动"}])
    _, [p_unrelated] = seed_material(kb["id"], "无关资料", [{"title": "无关点", "content": "无关"}])
    place(client, headers, kb["id"], p_old, old_parent["id"])
    place(client, headers, kb["id"], p_move, moving["id"])
    place(client, headers, kb["id"], p_unrelated, unrelated["id"])
    model = SummaryModel()
    for topic in (root, new_parent, moving, old_parent, unrelated):
        summarize(client, headers, monkeypatch, kb["id"], topic["id"], model)
    assert stale_ids(tree(client, headers, kb["id"])) == set()
    tracked = [root, new_parent, moving, old_parent, unrelated]
    before_inputs = {
        topic["id"]: [
            point["id"]
            for point in client.get(
                f"/api/v1/organization/topics/{topic['id']}", headers=headers
            ).json()["data"]["points"]
        ]
        for topic in tracked
    }

    response = client.post(
        f"/api/v1/organization/points/{p_move}/placement",
        headers=headers,
        json={
            "topic_id": old_parent["id"],
            "is_primary": True,
            "expected_version": tree(client, headers, kb["id"])["version"],
        },
    )
    assert response.status_code == 200, response.text
    current = tree(client, headers, kb["id"])
    after_inputs = {
        topic["id"]: [
            point["id"]
            for point in client.get(
                f"/api/v1/organization/topics/{topic['id']}", headers=headers
            ).json()["data"]["points"]
        ]
        for topic in tracked
    }
    changed = {
        topic["id"]
        for topic in tracked
        if before_inputs[topic["id"]] != after_inputs[topic["id"]]
    }
    assert changed == {old_parent["id"]}
    # The old confirmed relation remains valid, so New parent, Moving child and
    # Root still contain the very same model input.
    assert before_inputs[moving["id"]] == [p_move]
    assert after_inputs[moving["id"]] == [p_move]
    assert any(
        link["point_id"] == p_move
        and link["topic_id"] == moving["id"]
        and link["status"] == "confirmed"
        for link in current["placements"]
    )
    assert stale_ids(current) == changed


def test_multi_path_duplicate_links_mark_only_actual_input_additions_and_removals(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-multi-path")
    kb = create_kb(client, headers)
    root = new_topic(client, headers, kb["id"], "共同根")
    branch_a = new_topic(client, headers, kb["id"], "分支A", root["id"])
    branch_b = new_topic(client, headers, kb["id"], "分支B", root["id"])
    unrelated = new_topic(client, headers, kb["id"], "无关根")
    _, [p_a] = seed_material(kb["id"], "A资料", [{"title": "A点", "content": "A"}])
    _, [p_b] = seed_material(kb["id"], "B资料", [{"title": "B点", "content": "B"}])
    _, [p_unrelated] = seed_material(kb["id"], "无关资料", [{"title": "无关点", "content": "无关"}])
    place(client, headers, kb["id"], p_a, branch_a["id"])
    place(client, headers, kb["id"], p_b, branch_b["id"])
    place(client, headers, kb["id"], p_unrelated, unrelated["id"])
    model = SummaryModel()
    for topic in (root, branch_a, branch_b, unrelated):
        summarize(client, headers, monkeypatch, kb["id"], topic["id"], model)
    assert stale_ids(tree(client, headers, kb["id"])) == set()

    # Adding a second path for p_a under Branch B changes Branch B's unique input,
    # but Root already contained p_a through Branch A and must stay clean.
    added = client.post(
        f"/api/v1/organization/points/{p_a}/placement",
        headers=headers,
        json={
            "topic_id": branch_b["id"],
            "is_primary": False,
            "expected_version": tree(client, headers, kb["id"])["version"],
        },
    )
    assert added.status_code == 200, added.text
    current = tree(client, headers, kb["id"])
    assert stale_ids(current) == {branch_b["id"]}
    assert current["summary_states"][root["id"]]["dirty"] is False
    assert current["summary_states"][branch_a["id"]]["dirty"] is False
    assert current["summary_states"][unrelated["id"]]["dirty"] is False

    # Regenerate Branch B (v2) then remove every path for p_a: Branch A, Branch B
    # and Root all actually lose p_a; history of Branch B stays intact.
    summarize(client, headers, monkeypatch, kb["id"], branch_b["id"], SummaryModel())
    assert stale_ids(tree(client, headers, kb["id"])) == set()
    branch_history_before = client.get(
        f"/api/v1/organization/topics/{branch_b['id']}/summaries", headers=headers
    ).json()["data"]
    assert branch_history_before["total"] == 2
    removed = client.post(
        f"/api/v1/organization/points/{p_a}/placement",
        headers=headers,
        json={
            "topic_id": None,
            "is_primary": True,
            "expected_version": tree(client, headers, kb["id"])["version"],
        },
    )
    assert removed.status_code == 200, removed.text
    current = tree(client, headers, kb["id"])
    assert stale_ids(current) == {root["id"], branch_a["id"], branch_b["id"]}
    assert current["summary_states"][unrelated["id"]]["dirty"] is False
    assert current["summary_states"][branch_b["id"]]["version"] == 2
    branch_history_after = client.get(
        f"/api/v1/organization/topics/{branch_b['id']}/summaries", headers=headers
    ).json()["data"]
    assert branch_history_after["total"] == 2
    assert [item["body"] for item in branch_history_after["versions"]] == [
        item["body"] for item in branch_history_before["versions"]
    ]


def test_cross_library_unlink_marks_only_changed_source_and_target_chapters(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-cross-unlink")
    source_kb = create_kb(client, headers, "解除来源库")
    target_kb = create_kb(client, headers, "解除目标库")
    source_topic = new_topic(client, headers, source_kb["id"], "来源章")
    source_other = new_topic(client, headers, source_kb["id"], "来源无关")
    target_root = new_topic(client, headers, target_kb["id"], "目标根")
    target_child = new_topic(client, headers, target_kb["id"], "目标子章", target_root["id"])
    target_unrelated = new_topic(client, headers, target_kb["id"], "目标无关")
    _, [p_cross, p_keep] = seed_material(
        source_kb["id"],
        "来源资料",
        [
            {"title": "跨库点", "content": "跨库内容"},
            {"title": "来源保留点", "content": "保留内容"},
        ],
    )
    _, [p_source_other] = seed_material(
        source_kb["id"], "来源无关资料", [{"title": "来源无关点", "content": "无关"}]
    )
    _, [p_target] = seed_material(
        target_kb["id"], "目标资料", [{"title": "目标点", "content": "目标内容"}]
    )
    _, [p_target_other] = seed_material(
        target_kb["id"], "目标无关资料", [{"title": "目标无关点", "content": "无关"}]
    )
    place(client, headers, source_kb["id"], p_cross, source_topic["id"])
    place(client, headers, source_kb["id"], p_keep, source_topic["id"])
    place(client, headers, source_kb["id"], p_source_other, source_other["id"])
    place(client, headers, target_kb["id"], p_target, target_child["id"])
    place(client, headers, target_kb["id"], p_target_other, target_unrelated["id"])
    place_cross(
        client,
        headers,
        source_kb["id"],
        target_kb["id"],
        p_cross,
        target_child["id"],
    )
    model = SummaryModel()
    for kb_id, topic in (
        (source_kb["id"], source_topic),
        (source_kb["id"], source_other),
        (target_kb["id"], target_root),
        (target_kb["id"], target_child),
        (target_kb["id"], target_unrelated),
    ):
        summarize(client, headers, monkeypatch, kb_id, topic["id"], model)
    assert stale_ids(tree(client, headers, source_kb["id"])) == set()
    assert stale_ids(tree(client, headers, target_kb["id"])) == set()

    unlinked = client.post(
        f"/api/v1/organization/points/{p_cross}/placement",
        headers=headers,
        json={
            "topic_id": None,
            "is_primary": True,
            "expected_version": tree(client, headers, source_kb["id"])["version"],
        },
    )
    assert unlinked.status_code == 200, unlinked.text
    # Source chapter loses the point; target child/root lose the cross-library
    # point; unrelated chapters stay clean.
    assert stale_ids(tree(client, headers, source_kb["id"])) == {source_topic["id"]}
    assert stale_ids(tree(client, headers, target_kb["id"])) == {
        target_child["id"],
        target_root["id"],
    }
    assert tree(client, headers, source_kb["id"])["summary_states"][source_other["id"]]["dirty"] is False
    assert tree(client, headers, target_kb["id"])["summary_states"][target_unrelated["id"]]["dirty"] is False


def test_preexisting_dirty_state_and_history_flags_survive_unchanged_move(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-preserve-dirty")
    kb = create_kb(client, headers)
    root = new_topic(client, headers, kb["id"], "共同根")
    old_parent = new_topic(client, headers, kb["id"], "旧父", root["id"])
    moving = new_topic(client, headers, kb["id"], "移动子", old_parent["id"])
    new_parent = new_topic(client, headers, kb["id"], "新父", root["id"])
    _, [p_old] = seed_material(kb["id"], "旧父资料", [{"title": "旧父点", "content": "旧父旧内容"}])
    _, [p_moving] = seed_material(kb["id"], "移动资料", [{"title": "移动点", "content": "移动"}])
    _, [p_new] = seed_material(kb["id"], "新父资料", [{"title": "新父点", "content": "新父"}])
    place(client, headers, kb["id"], p_old, old_parent["id"])
    place(client, headers, kb["id"], p_moving, moving["id"])
    place(client, headers, kb["id"], p_new, new_parent["id"])
    for topic in (root, old_parent, moving, new_parent):
        summarize(client, headers, monkeypatch, kb["id"], topic["id"], SummaryModel())
    # Give Root two versions: v2 becomes dirty after editing its old-parent point;
    # v1 history stays clean and must not be rewritten.
    summarize(client, headers, monkeypatch, kb["id"], root["id"], SummaryModel(prefix="ROOT_V2"))
    before_history = client.get(
        f"/api/v1/organization/topics/{root['id']}/summaries", headers=headers
    ).json()["data"]
    assert [version["dirty"] for version in before_history["versions"]] == [False, False]
    edited = client.patch(
        f"/api/v1/points/{p_old}",
        headers=headers,
        json={"content": "旧父点新内容", "expected_version": 0},
    )
    assert edited.status_code == 200, edited.text
    current = tree(client, headers, kb["id"])
    assert stale_ids(current) == {old_parent["id"], root["id"]}
    moved = client.patch(
        f"/api/v1/organization/topics/{moving['id']}",
        headers=headers,
        json={
            "parent_id": new_parent["id"],
            "expected_version": tree(client, headers, kb["id"])["version"],
        },
    )
    assert moved.status_code == 200, moved.text
    current = tree(client, headers, kb["id"])
    # Root input is unchanged by the move and its existing dirty latest stays dirty;
    # Old parent and New parent actually change input; Moving child stays clean.
    assert stale_ids(current) == {root["id"], old_parent["id"], new_parent["id"]}
    assert current["summary_states"][root["id"]]["dirty"] is True
    assert current["summary_states"][root["id"]]["version"] == 2
    assert current["summary_states"][moving["id"]]["dirty"] is False
    after_history = client.get(
        f"/api/v1/organization/topics/{root['id']}/summaries", headers=headers
    ).json()["data"]
    assert [version["dirty"] for version in after_history["versions"]] == [True, False]
    assert [version["body"] for version in after_history["versions"]] == [
        version["body"] for version in before_history["versions"]
    ]


def test_point_patch_persists_content_manual_flag_and_summary_model_gets_new_body(
    client, monkeypatch
):
    queue_jobs(monkeypatch)
    headers = register_and_login(client, "summary-patch-persist")
    kb = create_kb(client, headers)
    root = new_topic(client, headers, kb["id"], "多路径根")
    branch_a = new_topic(client, headers, kb["id"], "路径A", root["id"])
    branch_b = new_topic(client, headers, kb["id"], "路径B", root["id"])
    _, [point_id] = seed_material(
        kb["id"],
        "多路径资料",
        [{"title": "多路径点", "content": "INITIAL_POINT_BODY"}],
    )
    place(client, headers, kb["id"], point_id, branch_a["id"])
    added = client.post(
        f"/api/v1/organization/points/{point_id}/placement",
        headers=headers,
        json={
            "topic_id": branch_b["id"],
            "is_primary": False,
            "expected_version": tree(client, headers, kb["id"])["version"],
        },
    )
    assert added.status_code == 200, added.text
    initial_model = SummaryModel()
    for topic in (root, branch_a, branch_b):
        summarize(client, headers, monkeypatch, kb["id"], topic["id"], initial_model)
    assert stale_ids(tree(client, headers, kb["id"])) == set()
    history_before = client.get(
        f"/api/v1/organization/topics/{branch_a['id']}/summaries", headers=headers
    ).json()["data"]

    first = client.patch(
        f"/api/v1/points/{point_id}",
        headers=headers,
        json={"content": "EDITED_C_MARKER", "expected_version": 0},
    )
    assert first.status_code == 200, first.text
    # Independent GET must observe the committed patch, not the pre-patch value.
    persisted = client.get(f"/api/v1/points/{point_id}", headers=headers)
    assert persisted.status_code == 200, persisted.text
    persisted_point = persisted.json()["data"]
    assert persisted_point["content"] == "EDITED_C_MARKER"
    assert persisted_point["version"] == 1
    assert persisted_point["manual_edited"] is True
    current = tree(client, headers, kb["id"])
    assert stale_ids(current) == {root["id"], branch_a["id"], branch_b["id"]}
    assert current["summary_states"][branch_a["id"]]["version"] == 1
    assert current["summary_states"][branch_a["id"]]["dirty"] is True

    summary_model = SummaryModel(prefix="AFTER_PATCH")
    summarize(client, headers, monkeypatch, kb["id"], branch_a["id"], summary_model)
    prompt_batch = json.loads(summary_model.calls[0].split("\n", 1)[1])
    assert [point["content"] for point in prompt_batch] == ["EDITED_C_MARKER"]
    assert prompt_batch[0]["manual_edited"] is True
    assert prompt_batch[0]["version"] == 1
    detail = client.get(
        f"/api/v1/organization/topics/{branch_a['id']}", headers=headers
    ).json()["data"]
    assert detail["points"][0]["content"] == "EDITED_C_MARKER"
    assert detail["summary"]["body"].startswith("AFTER_PATCH")
    history_after = client.get(
        f"/api/v1/organization/topics/{branch_a['id']}/summaries", headers=headers
    ).json()["data"]
    assert history_after["total"] == 2
    assert [item["body"] for item in history_after["versions"][1:]] == [
        item["body"] for item in history_before["versions"]
    ]

    second = client.patch(
        f"/api/v1/points/{point_id}",
        headers=headers,
        json={"content": "MULTIPATH_SECOND_BODY_CHANGE", "expected_version": 1},
    )
    assert second.status_code == 200, second.text
    persisted = client.get(f"/api/v1/points/{point_id}", headers=headers).json()["data"]
    assert persisted["content"] == "MULTIPATH_SECOND_BODY_CHANGE"
    assert persisted["version"] == 2
    assert persisted["manual_edited"] is True
    conflict = client.patch(
        f"/api/v1/points/{point_id}",
        headers=headers,
        json={"content": "STALE_CONFLICT_BODY", "expected_version": 1},
    )
    assert conflict.status_code == 409
    unchanged = client.get(f"/api/v1/points/{point_id}", headers=headers).json()["data"]
    assert unchanged["content"] == "MULTIPATH_SECOND_BODY_CHANGE"
    assert unchanged["version"] == 2 and unchanged["manual_edited"] is True
    assert stale_ids(tree(client, headers, kb["id"])) == {
        root["id"],
        branch_a["id"],
        branch_b["id"],
    }
