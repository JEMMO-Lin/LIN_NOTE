"""Targeted Wiki invalidation, scope safety and export boundaries."""
import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
import io
import json
from zipfile import ZipFile

from sqlalchemy import select

from app.core.config import settings
from app.core.database import async_session_factory
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from app.models.wiki_entry import WikiEntry
from app.services.ai_service import AIService
from app.services.folder_service import FolderService
from app.services.search_service import SearchService
from app.services.wiki_service import (
    WikiService,
    normalize_question,
    question_hash,
)
from test_api_workflows import create_kb, register_and_login
from test_scoped_retrieval import scoped_router


def user_id_of(client, headers):
    return client.get("/api/v1/auth/me", headers=headers).json()["data"]["id"]


def seed_material(kb_id, title):
    async def run():
        async with async_session_factory() as db:
            item = ContentItem(
                kb_id=kb_id,
                title=title,
                original_text=f"{title}原文",
                distilled_text=f"{title}提纯正文",
                source_type="text",
                status="processed",
            )
            db.add(item)
            await db.flush()
            point = KnowledgePoint(
                kb_id=kb_id,
                content_id=item.id,
                title=f"{title}知识点",
                content=f"{title}知识点正文",
            )
            db.add(point)
            await db.commit()
            return str(item.id), str(point.id)
    return asyncio.run(run())


def source_of(kb_id, material, title=None):
    content_id, point_id = material
    return {
        "point_id": point_id,
        "title": title or "知识点",
        "content": "知识点正文",
        "score": 0.9,
        "content_id": content_id,
        "kb_id": kb_id,
    }


def resolved_scope(user_id, **kwargs):
    async def run():
        async with async_session_factory() as db:
            return await FolderService(db).resolve_scope(user_id, **kwargs)
    return asyncio.run(run())


def seed_wiki(
    user_id,
    kb_id,
    question,
    answer,
    *,
    sources=None,
    query_scope=None,
    ask_count=5,
    is_published=True,
):
    scope = query_scope if query_scope is not None else {}
    scope_key = WikiService._scope_key(scope, kb_id)
    normalized = normalize_question(question)

    async def run():
        async with async_session_factory() as db:
            entry = WikiEntry(
                user_id=user_id,
                kb_id=kb_id,
                scope_key=scope_key,
                query_scope=scope,
                question=question,
                normalized_question=normalized,
                question_hash=question_hash(normalized),
                answer=answer,
                sources=list(sources or []),
                ask_count=ask_count,
                is_published=is_published,
                published_at=datetime.now(timezone.utc) if is_published else None,
            )
            db.add(entry)
            await db.commit()
            return str(entry.id)
    return asyncio.run(run())


def read_entry(entry_id):
    async def run():
        async with async_session_factory() as db:
            entry = await db.get(WikiEntry, entry_id)
            return {
                "question": entry.question,
                "answer": entry.answer,
                "sources": entry.sources,
                "ask_count": entry.ask_count,
                "is_published": entry.is_published,
                "kb_id": str(entry.kb_id) if entry.kb_id else None,
                "query_scope": entry.query_scope,
            }
    return asyncio.run(run())


def read_entry_full(entry_id):
    async def run():
        async with async_session_factory() as db:
            entry = await db.get(WikiEntry, entry_id)
            if entry is None:
                return None
            return {
                "question": entry.question,
                "normalized_question": entry.normalized_question,
                "question_hash": entry.question_hash,
                "scope_key": entry.scope_key,
                "answer": entry.answer,
                "sources": entry.sources,
                "ask_count": entry.ask_count,
                "is_published": entry.is_published,
                "published_at": (
                    entry.published_at.isoformat() if entry.published_at else None
                ),
                "updated_at": (
                    entry.updated_at.isoformat() if entry.updated_at else None
                ),
            }
    return asyncio.run(run())


def wiki_by_question(client, headers):
    response = client.get("/api/v1/wiki?published_only=false", headers=headers)
    assert response.status_code == 200, response.text
    return {item["question"]: item for item in response.json()["data"]}


def assert_invalidated(entry_id, original_count):
    stored = read_entry(entry_id)
    assert stored["answer"] is None
    assert stored["sources"] == []
    assert stored["is_published"] is False
    assert stored["ask_count"] == original_count
    assert stored["question"]
    assert stored["query_scope"] is not None
    return stored


def assert_preserved(entry_id, answer, original_count, source_count):
    stored = read_entry(entry_id)
    assert stored["answer"] == answer
    assert len(stored["sources"]) == source_count
    assert stored["is_published"] is True
    assert stored["ask_count"] == original_count
    return stored


def add_topic(client, headers, kb_id, name, parent_id=None):
    tree = client.get(f"/api/v1/organization/kb/{kb_id}/tree", headers=headers).json()["data"]
    response = client.post(
        f"/api/v1/organization/kb/{kb_id}/topics",
        headers=headers,
        json={
            "name": name,
            "parent_id": parent_id,
            "expected_version": tree["version"],
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def place_point(client, headers, kb_id, point_id, topic_id, primary=True):
    tree = client.get(f"/api/v1/organization/kb/{kb_id}/tree", headers=headers).json()["data"]
    response = client.post(
        f"/api/v1/organization/points/{point_id}/placement",
        headers=headers,
        json={
            "topic_id": topic_id,
            "is_primary": primary,
            "expected_version": tree["version"],
        },
    )
    assert response.status_code == 200, response.text


def topic_scope(kb_id, topic_id):
    return {
        "kb_ids": [kb_id],
        "topic_id": topic_id,
        "include_descendants": True,
    }


def move_kb(client, headers, kb_id, folder_id):
    kb = client.get(f"/api/v1/kb/{kb_id}", headers=headers).json()["data"]
    response = client.patch(
        f"/api/v1/kb/{kb_id}",
        headers=headers,
        json={"folder_id": folder_id, "expected_version": kb["version"]},
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def test_unrelated_entries_preserved_across_accounts_libraries_and_chapters(client, monkeypatch):
    owner = register_and_login(client, "wiki-scope-owner")
    outsider = register_and_login(client, "wiki-scope-outsider")
    owner_id, outsider_id = user_id_of(client, owner), user_id_of(client, outsider)
    kb_a = create_kb(client, owner, "A库")
    kb_b = create_kb(client, owner, "B库")
    out_kb = create_kb(client, outsider, "外部库")
    a1 = add_topic(client, owner, kb_a["id"], "A1")
    a2 = add_topic(client, owner, kb_a["id"], "A2")
    b1 = add_topic(client, owner, kb_b["id"], "B1")
    pa1 = seed_material(kb_a["id"], "A1资料")
    pa2 = seed_material(kb_a["id"], "A2资料")
    pb1 = seed_material(kb_b["id"], "B1资料")
    pout = seed_material(out_kb["id"], "外部资料")
    place_point(client, owner, kb_a["id"], pa1[1], a1["id"])
    place_point(client, owner, kb_a["id"], pa2[1], a2["id"])
    place_point(client, owner, kb_b["id"], pb1[1], b1["id"])

    ea1 = seed_wiki(owner_id, kb_a["id"], "A1旧问答？", "A1答案",
                    sources=[source_of(kb_a["id"], pa1)])
    ea2 = seed_wiki(owner_id, kb_a["id"], "A2旧问答？", "A2答案",
                    sources=[source_of(kb_a["id"], pa2)])
    et_a1 = seed_wiki(owner_id, kb_a["id"], "A1章节问答？", "A1章节答案",
                      sources=[source_of(kb_a["id"], pa1)],
                      query_scope=topic_scope(kb_a["id"], a1["id"]))
    et_a2 = seed_wiki(owner_id, kb_a["id"], "A2章节问答？", "A2章节答案",
                      sources=[source_of(kb_a["id"], pa2)],
                      query_scope=topic_scope(kb_a["id"], a2["id"]))
    eb1 = seed_wiki(owner_id, kb_b["id"], "B1问答？", "B1答案",
                    sources=[source_of(kb_b["id"], pb1)])
    eout = seed_wiki(outsider_id, out_kb["id"], "外部问答？", "外部答案",
                     sources=[source_of(out_kb["id"], pout)])

    # Structural changes in library A must not clear library B or the other account.
    add_topic(client, owner, kb_a["id"], "A3新章节")
    assert_preserved(ea1, "A1答案", 5, 1)
    assert_preserved(ea2, "A2答案", 5, 1)
    assert_preserved(et_a1, "A1章节答案", 5, 1)
    assert_preserved(et_a2, "A2章节答案", 5, 1)
    assert_preserved(eb1, "B1答案", 5, 1)
    assert_preserved(eout, "外部答案", 5, 1)

    # Renaming a chapter does not change scope membership.
    tree = client.get(f"/api/v1/organization/kb/{kb_a['id']}/tree", headers=owner).json()["data"]
    renamed = client.patch(
        f"/api/v1/organization/topics/{a2['id']}",
        headers=owner,
        json={"name": "A2改名", "description": "仅说明变化", "expected_version": tree["version"]},
    )
    assert renamed.status_code == 200, renamed.text
    assert_preserved(et_a2, "A2章节答案", 5, 1)

    # Editing a different knowledge point in the same library only invalidates its own answers.
    edited = client.patch(
        f"/api/v1/points/{pa2[1]}",
        headers=owner,
        json={"content": "A2新知识点正文", "expected_version": 0},
    )
    assert edited.status_code == 200, edited.text
    assert_preserved(ea1, "A1答案", 5, 1)
    assert_preserved(et_a1, "A1章节答案", 5, 1)
    assert_preserved(eb1, "B1答案", 5, 1)
    assert_preserved(eout, "外部答案", 5, 1)
    assert_invalidated(ea2, 5)
    assert_invalidated(et_a2, 5)

    # Editing library B's source does not touch library A or the outsider.
    edited_b = client.patch(
        f"/api/v1/points/{pb1[1]}",
        headers=owner,
        json={"content": "B1新知识点正文", "expected_version": 0},
    )
    assert edited_b.status_code == 200, edited_b.text
    assert_preserved(ea1, "A1答案", 5, 1)
    assert_preserved(eout, "外部答案", 5, 1)
    assert_invalidated(eb1, 5)

    # Invalidated entries remain visible in the API with question and count, but no stale answer.
    listed = wiki_by_question(client, owner)
    stale = listed["A2旧问答？"]
    assert stale["answer"] is None
    assert stale["sources"] == []
    assert stale["ask_count"] == 5
    assert stale["is_published"] is False


def test_source_delete_edit_merge_and_point_delete_invalidate_only_related(client, monkeypatch):
    headers = register_and_login(client, "wiki-source-changes")
    uid = user_id_of(client, headers)
    kb = create_kb(client, headers, "来源变化库")
    keep_mat = seed_material(kb["id"], "保留资料")
    delete_mat = seed_material(kb["id"], "删除资料")
    edit_mat = seed_material(kb["id"], "原文修改资料")
    point_mat = seed_material(kb["id"], "删除知识点资料")
    merge_target = seed_material(kb["id"], "合并目标资料")
    merge_source = seed_material(kb["id"], "合并来源资料")
    keep_entry = seed_wiki(uid, kb["id"], "保留问答？", "保留旧答案",
                           sources=[source_of(kb["id"], keep_mat)])

    delete_entry = seed_wiki(uid, kb["id"], "待删来源问答？", "待删来源答案",
                             sources=[source_of(kb["id"], delete_mat)])
    deleted = client.delete(f"/api/v1/contents/{delete_mat[0]}", headers=headers)
    assert deleted.status_code == 200, deleted.text
    assert_invalidated(delete_entry, 5)
    # An invalidated entry cannot be manually edited back into a candidate or republished.
    blocked_answer = client.patch(
        f"/api/v1/wiki/{delete_entry}",
        headers=headers,
        json={"answer": "手动恢复答案"},
    )
    assert blocked_answer.status_code == 422, blocked_answer.text
    blocked_publish = client.patch(
        f"/api/v1/wiki/{delete_entry}",
        headers=headers,
        json={"answer": "手动恢复答案", "is_published": True},
    )
    assert blocked_publish.status_code == 422, blocked_publish.text
    blocked_flag = client.patch(
        f"/api/v1/wiki/{delete_entry}",
        headers=headers,
        json={"is_published": True},
    )
    assert blocked_flag.status_code == 422, blocked_flag.text
    assert_invalidated(delete_entry, 5)
    assert_preserved(keep_entry, "保留旧答案", 5, 1)

    edit_entry = seed_wiki(uid, kb["id"], "待改原文问答？", "待改原文答案",
                           sources=[source_of(kb["id"], edit_mat)])
    edited = client.patch(
        f"/api/v1/contents/{edit_mat[0]}",
        headers=headers,
        json={"original_text": "更新后的原文"},
    )
    assert edited.status_code == 200, edited.text
    assert_invalidated(edit_entry, 5)
    assert_preserved(keep_entry, "保留旧答案", 5, 1)

    point_entry = seed_wiki(uid, kb["id"], "待删知识点问答？", "待删知识点答案",
                            sources=[source_of(kb["id"], point_mat)])
    removed = client.delete(f"/api/v1/points/{point_mat[1]}", headers=headers)
    assert removed.status_code == 200, removed.text
    assert_invalidated(point_entry, 5)
    assert_preserved(keep_entry, "保留旧答案", 5, 1)

    target_entry = seed_wiki(uid, kb["id"], "合并目标问答？", "合并目标旧答案",
                             sources=[source_of(kb["id"], merge_target)])
    source_entry = seed_wiki(uid, kb["id"], "合并来源问答？", "合并来源旧答案",
                             sources=[source_of(kb["id"], merge_source)])

    async def fake_merge(self, texts):
        return "合并后的提纯正文"

    async def fake_summarize(self, text, style="medium", fields=None):
        return {"summary": "合并后的摘要"}

    async def fake_extract(self, text):
        return [{"title": "合并知识点", "content": "合并后的知识点"}]

    monkeypatch.setattr(AIService, "merge", fake_merge)
    monkeypatch.setattr(AIService, "summarize", fake_summarize)
    monkeypatch.setattr(AIService, "extract_knowledge_points", fake_extract)
    merged = client.post(
        "/api/v1/merge",
        headers=headers,
        json={"target_id": merge_target[0], "source_ids": [merge_source[0]]},
    )
    assert merged.status_code == 200, merged.text
    assert_invalidated(target_entry, 5)
    assert_invalidated(source_entry, 5)
    assert_preserved(keep_entry, "保留旧答案", 5, 1)

    # A related material's title change also invalidates its cited answers only.
    title_entry = seed_wiki(uid, kb["id"], "改标题问答？", "改标题旧答案",
                            sources=[source_of(kb["id"], keep_mat)])
    retitled = client.patch(
        f"/api/v1/contents/{keep_mat[0]}",
        headers=headers,
        json={"title": "保留资料新标题"},
    )
    assert retitled.status_code == 200, retitled.text
    assert_invalidated(title_entry, 5)

    # Moving a material's collection chapter is also a related source change.
    chapter = add_topic(client, headers, kb["id"], "移动资料章节")
    tree = client.get(f"/api/v1/organization/kb/{kb['id']}/tree", headers=headers).json()["data"]
    move_entry = seed_wiki(uid, kb["id"], "移动资料章节问答？", "移动资料旧答案",
                           sources=[source_of(kb["id"], keep_mat)])
    moved = client.patch(
        f"/api/v1/contents/{keep_mat[0]}",
        headers=headers,
        json={
            "collection_topic_id": chapter["id"],
            "expected_tree_version": tree["version"],
        },
    )
    assert moved.status_code == 200, moved.text
    assert_invalidated(move_entry, 5)


def test_unverifiable_legacy_sources_are_preserved_but_not_reused_or_exported(client, monkeypatch):
    from app.services.interfaces.search_service import SearchHit
    headers = register_and_login(client, "wiki-unverifiable")
    uid = user_id_of(client, headers)
    kb = create_kb(client, headers, "异常旧来源库")
    mat = seed_material(kb["id"], "异常旧来源资料")
    empty_id = seed_wiki(
        uid, kb["id"], "空来源旧问答？", "EMPTY_UNVERIFIABLE_ANSWER",
        sources=[], ask_count=7, is_published=True,
    )
    malformed_id = seed_wiki(
        uid, kb["id"], "畸形来源旧问答？", "MALFORMED_UNVERIFIABLE_ANSWER",
        sources=[{"title": "旧来源", "kb_id": kb["id"]}],
        ask_count=8, is_published=True,
    )

    # A same-library knowledge change must not batch-clear unverifiable legacy rows.
    edited = client.patch(
        f"/api/v1/points/{mat[1]}",
        headers=headers,
        json={"content": "异常旧来源库新正文", "expected_version": 0},
    )
    assert edited.status_code == 200, edited.text
    for entry_id, answer, count in (
        (empty_id, "EMPTY_UNVERIFIABLE_ANSWER", 7),
        (malformed_id, "MALFORMED_UNVERIFIABLE_ANSWER", 8),
    ):
        stored = read_entry(entry_id)
        assert stored["answer"] == answer
        assert stored["is_published"] is True
        assert stored["ask_count"] == count
    assert read_entry(malformed_id)["sources"] == [{"title": "旧来源", "kb_id": kb["id"]}]

    # List and every export surface hide/redact answers that cannot be verified.
    listed = wiki_by_question(client, headers)
    for question, count in (("空来源旧问答？", 7), ("畸形来源旧问答？", 8)):
        assert listed[question]["answer"] is None
        assert listed[question]["sources"] == []
        assert listed[question]["is_published"] is False
        assert listed[question]["ask_count"] == count

    def export(payload):
        response = client.post("/api/v1/exports", headers=headers, json=payload)
        assert response.status_code == 200, response.text
        with ZipFile(io.BytesIO(response.content)) as archive:
            return {
                name: archive.read(name).decode("utf-8")
                for name in archive.namelist()
            }

    full_md = export({
        "kb_ids": [kb["id"]], "format": "full_notes", "include_wiki": True,
    })[f"{kb['id']}/knowledge.md"]
    for forbidden in (
        "EMPTY_UNVERIFIABLE_ANSWER",
        "MALFORMED_UNVERIFIABLE_ANSWER",
        "空来源旧问答？",
        "畸形来源旧问答？",
    ):
        assert forbidden not in full_md
    legacy_files = export({"kb_ids": [kb["id"]], "format": "markdown"})
    legacy_json = json.loads(legacy_files[f"{kb['id']}/knowledge.json"])
    legacy_md = legacy_files[f"{kb['id']}/knowledge.md"]
    for entry in legacy_json["wiki"]:
        if entry["question"] in {"空来源旧问答？", "畸形来源旧问答？"}:
            assert entry["answer"] is None
            assert entry["sources"] == []
            assert entry["is_published"] is False
            assert entry["ask_count"] in {7, 8}
    for forbidden in ("EMPTY_UNVERIFIABLE_ANSWER", "MALFORMED_UNVERIFIABLE_ANSWER"):
        assert forbidden not in legacy_md
        assert forbidden not in legacy_files[f"{kb['id']}/knowledge.json"]

    # Direct republish of an unverifiable entry is rejected.
    blocked = client.patch(
        f"/api/v1/wiki/{malformed_id}",
        headers=headers,
        json={"answer": "手动答案", "is_published": True},
    )
    assert blocked.status_code == 422, blocked.text
    blocked_flag = client.patch(
        f"/api/v1/wiki/{malformed_id}",
        headers=headers,
        json={"is_published": True},
    )
    assert blocked_flag.status_code == 422, blocked_flag.text

    # Asking misses the old answer; a successful real model answer replaces the row validly.
    async def fake_search(self, query, kb_id=None, mode="hybrid", top_k=10):
        return [SearchHit(
            point_id=mat[1], title="异常旧来源资料知识点", content="异常旧来源资料知识点正文",
            score=0.9, content_id=mat[0], kb_id=kb["id"], content_title="异常旧来源资料",
        )]

    async def fake_answer(self, question, context):
        return "重新验证后的模型回答"

    monkeypatch.setattr(SearchService, "search_documents", fake_search)
    monkeypatch.setattr(AIService, "answer", fake_answer)
    monkeypatch.setattr(settings, "llm_wiki_publish_threshold", 5)
    response = client.post(
        "/api/v1/points/ask",
        headers=headers,
        json={"question": "空来源旧问答？", "kb_id": kb["id"]},
    )
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["wiki_hit"] is False
    assert data["answer"] == "重新验证后的模型回答"
    restored = read_entry(empty_id)
    assert restored["answer"] == "重新验证后的模型回答"
    assert restored["sources"][0]["point_id"] == mat[1]
    assert restored["ask_count"] == 8
    assert restored["is_published"] is True
    # The other unverifiable row stays safely hidden until its own fresh answer succeeds.
    assert read_entry(malformed_id)["answer"] == "MALFORMED_UNVERIFIABLE_ANSWER"
    assert wiki_by_question(client, headers)["畸形来源旧问答？"]["answer"] is None


def test_topic_move_merge_delete_and_placement_changes_revalidate_scope(client):
    headers = register_and_login(client, "wiki-topic-changes")
    uid = user_id_of(client, headers)
    kb = create_kb(client, headers, "章节变化库")
    root = add_topic(client, headers, kb["id"], "根")
    child = add_topic(client, headers, kb["id"], "子", root["id"])
    other = add_topic(client, headers, kb["id"], "旁支")
    p_child = seed_material(kb["id"], "子资料")
    p_other = seed_material(kb["id"], "旁支资料")
    place_point(client, headers, kb["id"], p_child[1], child["id"])
    place_point(client, headers, kb["id"], p_other[1], other["id"])

    e_child = seed_wiki(uid, kb["id"], "子章问答？", "子章答案",
                        sources=[source_of(kb["id"], p_child)],
                        query_scope=topic_scope(kb["id"], child["id"]))
    e_root = seed_wiki(uid, kb["id"], "根章问答？", "根章答案",
                       sources=[source_of(kb["id"], p_child)],
                       query_scope=topic_scope(kb["id"], root["id"]))
    e_other = seed_wiki(uid, kb["id"], "旁支问答？", "旁支答案",
                        sources=[source_of(kb["id"], p_other)],
                        query_scope=topic_scope(kb["id"], other["id"]))

    # Removing the point from the child chapter invalidates child/ancestor scopes only.
    place_point(client, headers, kb["id"], p_child[1], None)
    assert_invalidated(e_child, 5)
    assert_invalidated(e_root, 5)
    assert_preserved(e_other, "旁支答案", 5, 1)

    # Re-place and verify deleting a merged chapter keeps ancestor scope valid.
    place_point(client, headers, kb["id"], p_child[1], child["id"])
    e_child2 = seed_wiki(uid, kb["id"], "子章删除问答？", "子章删除答案",
                         sources=[source_of(kb["id"], p_child)],
                         query_scope=topic_scope(kb["id"], child["id"]))
    e_root2 = seed_wiki(uid, kb["id"], "根章保留问答？", "根章保留答案",
                        sources=[source_of(kb["id"], p_child)],
                        query_scope=topic_scope(kb["id"], root["id"]))
    tree = client.get(f"/api/v1/organization/kb/{kb['id']}/tree", headers=headers).json()["data"]
    deleted = client.delete(
        f"/api/v1/organization/topics/{child['id']}?expected_version={tree['version']}",
        headers=headers,
    )
    assert deleted.status_code == 200, deleted.text
    assert_invalidated(e_child2, 5)
    assert_preserved(e_root2, "根章保留答案", 5, 1)
    assert_preserved(e_other, "旁支答案", 5, 1)

    # Moving a subtree out of its ancestor invalidates ancestor scope, not the subtree scope.
    root2 = add_topic(client, headers, kb["id"], "新根")
    mid = add_topic(client, headers, kb["id"], "中层", root2["id"])
    leaf = add_topic(client, headers, kb["id"], "叶", mid["id"])
    p_leaf = seed_material(kb["id"], "叶子资料")
    place_point(client, headers, kb["id"], p_leaf[1], leaf["id"])
    e_root2 = seed_wiki(uid, kb["id"], "新根问答？", "新根答案",
                        sources=[source_of(kb["id"], p_leaf)],
                        query_scope=topic_scope(kb["id"], root2["id"]))
    e_mid = seed_wiki(uid, kb["id"], "中层问答？", "中层答案",
                      sources=[source_of(kb["id"], p_leaf)],
                      query_scope=topic_scope(kb["id"], mid["id"]))
    tree = client.get(f"/api/v1/organization/kb/{kb['id']}/tree", headers=headers).json()["data"]
    moved = client.patch(
        f"/api/v1/organization/topics/{mid['id']}",
        headers=headers,
        json={"parent_id": None, "expected_version": tree["version"]},
    )
    assert moved.status_code == 200, moved.text
    assert_invalidated(e_root2, 5)
    assert_preserved(e_mid, "中层答案", 5, 1)


def test_folder_membership_and_library_deletion_boundaries(client):
    headers = register_and_login(client, "wiki-folder-kb")
    uid = user_id_of(client, headers)
    kb_a = create_kb(client, headers, "夹A库")
    kb_b = create_kb(client, headers, "夹B库")
    p_a = seed_material(kb_a["id"], "夹A资料")
    p_b = seed_material(kb_b["id"], "夹B资料")
    folder_a = client.post("/api/v1/folders", headers=headers, json={"name": "夹A"}).json()["data"]
    folder_b = client.post("/api/v1/folders", headers=headers, json={"name": "夹B"}).json()["data"]
    move_kb(client, headers, kb_a["id"], folder_a["id"])
    move_kb(client, headers, kb_b["id"], folder_b["id"])
    scope_a = resolved_scope(uid, folder_id=folder_a["id"])
    scope_b = resolved_scope(uid, folder_id=folder_b["id"])
    e_folder_a = seed_wiki(uid, None, "夹A问答？", "夹A答案",
                           sources=[source_of(kb_a["id"], p_a)],
                           query_scope=scope_a)
    e_folder_b = seed_wiki(uid, None, "夹B问答？", "夹B答案",
                           sources=[source_of(kb_b["id"], p_b)],
                           query_scope=scope_b)
    e_single_a = seed_wiki(uid, kb_a["id"], "夹A单库问答？", "夹A单库答案",
                           sources=[source_of(kb_a["id"], p_a)])
    e_single_b = seed_wiki(uid, kb_b["id"], "夹B单库问答？", "夹B单库答案",
                           sources=[source_of(kb_b["id"], p_b)])

    # Moving B into folder A changes both folders' membership snapshots only.
    move_kb(client, headers, kb_b["id"], folder_a["id"])
    assert_invalidated(e_folder_a, 5)
    assert_invalidated(e_folder_b, 5)
    assert_preserved(e_single_a, "夹A单库答案", 5, 1)
    assert_preserved(e_single_b, "夹B单库答案", 5, 1)

    # Creating another library directly in the folder also expands the folder scope.
    scope_ab = resolved_scope(uid, folder_id=folder_a["id"])
    e_folder_ab = seed_wiki(uid, None, "夹AB问答？", "夹AB答案",
                            sources=[source_of(kb_a["id"], p_a)],
                            query_scope=scope_ab)
    created = client.post(
        "/api/v1/kb",
        headers=headers,
        json={"name": "夹C库", "folder_id": folder_a["id"]},
    )
    assert created.status_code == 200, created.text
    assert_invalidated(e_folder_ab, 5)

    # Folder edits (rename/auto-classify) do not invalidate, deleting a folder does.
    scope_ab = resolved_scope(uid, folder_id=folder_a["id"])
    e_folder_stable = seed_wiki(uid, None, "夹稳定问答？", "夹稳定答案",
                                sources=[source_of(kb_a["id"], p_a)],
                                query_scope=scope_ab)
    folder = client.get("/api/v1/folders", headers=headers).json()["data"]
    current_a = next(item for item in folder if item["id"] == folder_a["id"])
    edited = client.patch(
        f"/api/v1/folders/{folder_a['id']}",
        headers=headers,
        json={
            "name": "夹A改名",
            "position": 1,
            "auto_classify": True,
            "expected_version": current_a["version"],
        },
    )
    assert edited.status_code == 200, edited.text
    assert_preserved(e_folder_stable, "夹稳定答案", 5, 1)
    current_a = edited.json()["data"]
    deleted = client.delete(
        f"/api/v1/folders/{folder_a['id']}?expected_version={current_a['version']}",
        headers=headers,
    )
    assert deleted.status_code == 200, deleted.text
    assert_invalidated(e_folder_stable, 5)
    assert_preserved(e_single_a, "夹A单库答案", 5, 1)

    # Deleting a library clears only surviving entries that cite it or shared its scope.
    kb_c = create_kb(client, headers, "删库C")
    kb_d = create_kb(client, headers, "留库D")
    p_c = seed_material(kb_c["id"], "C资料")
    p_d = seed_material(kb_d["id"], "D资料")
    e_global_c = seed_wiki(uid, None, "全库C问答？", "全库C答案",
                           sources=[source_of(kb_c["id"], p_c)])
    e_global_d = seed_wiki(uid, None, "全库D问答？", "全库D答案",
                           sources=[source_of(kb_d["id"], p_d)])
    e_multi = seed_wiki(uid, None, "多库问答？", "多库答案",
                        sources=[source_of(kb_c["id"], p_c), source_of(kb_d["id"], p_d)],
                        query_scope=resolved_scope(uid, kb_ids=[kb_c["id"], kb_d["id"]]))
    e_global_empty = seed_wiki(uid, None, "空来源全库问答？", "空来源旧答案", sources=[])
    deleted_kb = client.delete(f"/api/v1/kb/{kb_c['id']}", headers=headers)
    assert deleted_kb.status_code == 200, deleted_kb.text
    assert_invalidated(e_global_c, 5)
    assert_invalidated(e_multi, 5)
    # Empty/malformed legacy sources are not cleared merely from a same-account change.
    preserved_unverifiable = read_entry(e_global_empty)
    assert preserved_unverifiable["answer"] == "空来源旧答案"
    assert preserved_unverifiable["sources"] == []
    assert preserved_unverifiable["is_published"] is True
    assert preserved_unverifiable["ask_count"] == 5
    listed = wiki_by_question(client, headers)
    assert listed["空来源全库问答？"]["answer"] is None
    assert listed["空来源全库问答？"]["sources"] == []
    assert listed["空来源全库问答？"]["is_published"] is False
    assert listed["空来源全库问答？"]["ask_count"] == 5
    assert_preserved(e_global_d, "全库D答案", 5, 1)
    assert_preserved(e_single_b, "夹B单库答案", 5, 1)


def test_valid_hit_degraded_no_count_and_explicit_reask_preserves_threshold(client, monkeypatch):
    headers = register_and_login(client, "wiki-hit-degrade")
    uid = user_id_of(client, headers)
    kb = create_kb(client, headers, "问答阈值库")
    material = seed_material(kb["id"], "阈值资料")
    question = "阈值问题？"
    scope = resolved_scope(uid, content_ids=[material[0]])
    entry_id = seed_wiki(
        uid,
        kb["id"],
        question,
        "旧发布答案",
        sources=[source_of(kb["id"], material)],
        query_scope=scope,
        ask_count=4,
        is_published=True,
    )
    calls = {"model": 0}
    model_state = {"fail": False}

    class Model:
        async def complete(self, prompt, **kwargs):
            calls["model"] += 1
            if model_state["fail"]:
                raise RuntimeError("synthetic provider down")
            return SimpleNamespace(content="新的真实模型回答")

        async def embed(self, text):
            raise RuntimeError("no embedding in test")

    from app.services.interfaces.search_service import SearchHit
    search_hits = [SearchHit(
        point_id=material[1],
        title="阈值资料知识点",
        content="阈值资料知识点正文",
        score=0.9,
        content_id=material[0],
        kb_id=kb["id"],
        content_title="阈值资料",
    )]

    async def fake_search(self, query, kb_id=None, mode="hybrid", top_k=10):
        return search_hits

    monkeypatch.setattr(SearchService, "search_documents", fake_search)
    monkeypatch.setattr(
        "app.api.v1.knowledge_points.get_user_llm_router",
        scoped_router(Model()),
    )
    monkeypatch.setattr(settings, "llm_wiki_publish_threshold", 3)

    def ask(question_text=question):
        response = client.post(
            "/api/v1/points/ask",
            headers=headers,
            json={"question": question_text, "content_ids": [material[0]]},
        )
        assert response.status_code == 200, response.text
        return response.json()["data"]

    # A valid published entry is still a hit and advances its count without a model call.
    valid = ask()
    assert valid["wiki_hit"] is True
    assert valid["answer_source"] == "wiki"
    assert valid["answer"] == "旧发布答案"
    assert valid["ask_count"] == 5
    assert calls["model"] == 0

    # Invalidate the entry through its source.  A degraded model answer must not save or count.
    edited = client.patch(
        f"/api/v1/points/{material[1]}",
        headers=headers,
        json={"content": "更新后的阈值知识点", "expected_version": 0},
    )
    assert edited.status_code == 200, edited.text
    stored = assert_invalidated(entry_id, 5)
    assert stored["query_scope"]["content_ids"] == [material[0]]

    model_state["fail"] = True
    degraded = ask()
    assert degraded["answer_degraded"] is True
    assert degraded["wiki_hit"] is False
    assert degraded["wiki_created"] is False
    stored_after_fail = read_entry(entry_id)
    assert stored_after_fail["answer"] is None
    assert stored_after_fail["sources"] == []
    assert stored_after_fail["ask_count"] == 5
    assert stored_after_fail["is_published"] is False
    assert calls["model"] == 1

    # A successful real answer updates the same row, increments count and republishes at threshold.
    model_state["fail"] = False
    recovered = ask()
    assert recovered["answer_degraded"] is False
    assert recovered["wiki_hit"] is False
    assert recovered["wiki_created"] is True
    assert recovered["answer"] == "新的真实模型回答"
    assert recovered["ask_count"] == 6
    assert calls["model"] == 2
    final = read_entry(entry_id)
    assert final["answer"] == "新的真实模型回答"
    assert final["sources"][0]["point_id"] == material[1]
    assert final["ask_count"] == 6
    assert final["is_published"] is True

    # Explicitly reusing a published entry only prefills in the UI; backend hit uses fresh sources.
    reused = ask()
    assert reused["wiki_hit"] is True
    assert reused["ask_count"] == 7
    assert calls["model"] == 2


def test_unverifiable_entries_public_views_mask_and_all_patches_are_blocked(client):
    headers = register_and_login(client, "wiki-public-surface")
    outsider = register_and_login(client, "wiki-public-surface-outsider")
    uid = user_id_of(client, headers)
    kb = create_kb(client, headers, "公开响应库")
    material = seed_material(kb["id"], "公开响应资料")
    empty_id = seed_wiki(
        uid, kb["id"], "空来源详情问题？", "SECRET_empty_answer",
        sources=[], ask_count=7, is_published=True,
    )
    malformed_id = seed_wiki(
        uid, kb["id"], "畸形来源详情问题？", "SECRET_malformed_answer",
        sources=[{"title": "SECRET_SOURCE_TITLE"}],
        ask_count=8, is_published=True,
    )
    invalidated_id = seed_wiki(
        uid, kb["id"], "已失效详情问题？", None,
        sources=[], ask_count=9, is_published=False,
    )
    valid_id = seed_wiki(
        uid, kb["id"], "有效详情问题？", "VALID_DETAIL_ANSWER",
        sources=[source_of(kb["id"], material)],
        ask_count=5, is_published=True,
    )
    before = {
        entry_id: read_entry_full(entry_id)
        for entry_id in (empty_id, malformed_id, invalidated_id, valid_id)
    }

    def assert_safe_shell(payload, question, ask_count):
        assert payload["question"] == question
        assert payload["ask_count"] == ask_count
        assert payload["answer"] is None
        assert payload["sources"] == []
        assert payload["is_published"] is False
        assert payload["published_at"] is None
        for secret in (
            "SECRET_empty_answer",
            "SECRET_malformed_answer",
            "SECRET_SOURCE_TITLE",
            "VALID_DETAIL_ANSWER",
        ):
            assert secret not in json.dumps(payload, ensure_ascii=False)

    # List and both detail surfaces return the same safe shell without changing the DB.
    listed = client.get("/api/v1/wiki?published_only=false", headers=headers)
    assert listed.status_code == 200, listed.text
    assert "SECRET_empty_answer" not in listed.text
    assert "SECRET_malformed_answer" not in listed.text
    assert "SECRET_SOURCE_TITLE" not in listed.text
    by_id = {item["id"]: item for item in listed.json()["data"]}
    assert_safe_shell(by_id[empty_id], "空来源详情问题？", 7)
    assert_safe_shell(by_id[malformed_id], "畸形来源详情问题？", 8)
    assert_safe_shell(by_id[invalidated_id], "已失效详情问题？", 9)
    assert by_id[valid_id]["answer"] == "VALID_DETAIL_ANSWER"
    assert len(by_id[valid_id]["sources"]) == 1
    assert by_id[valid_id]["is_published"] is True

    for entry_id, question, count in (
        (empty_id, "空来源详情问题？", 7),
        (malformed_id, "畸形来源详情问题？", 8),
        (invalidated_id, "已失效详情问题？", 9),
    ):
        detail = client.get(f"/api/v1/wiki/{entry_id}", headers=headers)
        assert detail.status_code == 200, detail.text
        assert_safe_shell(detail.json()["data"], question, count)
        assert "SECRET_empty_answer" not in detail.text
        assert "SECRET_malformed_answer" not in detail.text
        assert "SECRET_SOURCE_TITLE" not in detail.text
    for entry_id, expected in before.items():
        assert read_entry_full(entry_id) == expected

    # Every PATCH on an invalid/unverifiable entry is rejected before any write.
    patch_payloads = [
        {"question": "只改问题的标题？"},
        {"answer": "手动写回答案"},
        {"answer": "手动写回答案", "is_published": True},
        {"is_published": True},
        {"is_published": False},
    ]
    for entry_id in (empty_id, malformed_id, invalidated_id):
        for patch in patch_payloads:
            response = client.patch(
                f"/api/v1/wiki/{entry_id}", headers=headers, json=patch
            )
            assert response.status_code == 422, (patch, response.text)
            assert "SECRET_empty_answer" not in response.text
            assert "SECRET_malformed_answer" not in response.text
            assert "SECRET_SOURCE_TITLE" not in response.text
            assert "空来源详情问题？" not in response.text
            assert "畸形来源详情问题？" not in response.text
            assert "已失效详情问题？" not in response.text
            assert "手动写回答案" not in response.text
            assert read_entry_full(entry_id) == before[entry_id]

    # Reading and rejected writes never mutate the database.
    after_reads = client.get("/api/v1/wiki?published_only=false", headers=headers)
    assert after_reads.status_code == 200, after_reads.text
    for entry_id, expected in before.items():
        assert read_entry_full(entry_id) == expected

    # Normal valid entries keep full detail, editing, publishing and conflict checks.
    valid_detail = client.get(f"/api/v1/wiki/{valid_id}", headers=headers)
    assert valid_detail.status_code == 200, valid_detail.text
    valid_data = valid_detail.json()["data"]
    assert valid_data["answer"] == "VALID_DETAIL_ANSWER"
    assert len(valid_data["sources"]) == 1
    assert valid_data["is_published"] is True
    edited = client.patch(
        f"/api/v1/wiki/{valid_id}",
        headers=headers,
        json={"question": "有效详情问题更新？", "answer": "UPDATED_VALID_ANSWER"},
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"]["question"] == "有效详情问题更新？"
    assert edited.json()["data"]["answer"] == "UPDATED_VALID_ANSWER"
    unpublished = client.patch(
        f"/api/v1/wiki/{valid_id}", headers=headers, json={"is_published": False}
    )
    assert unpublished.status_code == 200, unpublished.text
    assert unpublished.json()["data"]["is_published"] is False
    assert len(unpublished.json()["data"]["sources"]) == 1
    republished = client.patch(
        f"/api/v1/wiki/{valid_id}", headers=headers, json={"is_published": True}
    )
    assert republished.status_code == 200, republished.text
    assert republished.json()["data"]["is_published"] is True

    # Cross-account detail/PATCH/DELETE are rejected; the owner can delete invalid entries.
    for method in ("get", "delete"):
        denied = getattr(client, method)(f"/api/v1/wiki/{empty_id}", headers=outsider)
        assert denied.status_code == 403, denied.text
    denied_patch = client.patch(
        f"/api/v1/wiki/{empty_id}",
        headers=outsider,
        json={"question": "越权改问题？"},
    )
    assert denied_patch.status_code == 403, denied_patch.text
    denied_valid_delete = client.delete(f"/api/v1/wiki/{valid_id}", headers=outsider)
    assert denied_valid_delete.status_code == 403, denied_valid_delete.text
    assert read_entry_full(empty_id) == before[empty_id]
    assert read_entry_full(malformed_id) == before[malformed_id]

    for entry_id in (empty_id, malformed_id, invalidated_id):
        removed = client.delete(f"/api/v1/wiki/{entry_id}", headers=headers)
        assert removed.status_code == 200, removed.text
        assert read_entry_full(entry_id) is None
    assert read_entry_full(valid_id) is not None


def test_legacy_invalidated_entry_and_selected_content_scope(client, monkeypatch):
    from app.services.interfaces.search_service import SearchHit
    headers = register_and_login(client, "wiki-legacy-invalid")
    uid = user_id_of(client, headers)
    kb = create_kb(client, headers, "旧数据兼容库")
    mat_a = seed_material(kb["id"], "旧A资料")
    mat_b = seed_material(kb["id"], "旧B资料")
    legacy_bad = seed_wiki(
        uid,
        kb["id"],
        "旧失效问题？",
        None,
        sources=[],
        ask_count=4,
        is_published=False,
    )
    legacy_good = seed_wiki(
        uid,
        kb["id"],
        "旧有效问题？",
        "旧有效答案",
        sources=[source_of(kb["id"], mat_a)],
        ask_count=2,
        is_published=True,
    )
    content_entry = seed_wiki(
        uid,
        kb["id"],
        "所选资料问题？",
        "所选资料旧答案",
        sources=[source_of(kb["id"], mat_a), source_of(kb["id"], mat_b)],
        query_scope=resolved_scope(uid, content_ids=[mat_a[0], mat_b[0]]),
        ask_count=3,
        is_published=True,
    )
    listed = wiki_by_question(client, headers)
    assert listed["旧失效问题？"]["answer"] is None
    assert listed["旧失效问题？"]["ask_count"] == 4
    assert listed["旧失效问题？"]["is_published"] is False
    assert listed["旧有效问题？"]["answer"] == "旧有效答案"
    assert read_entry(legacy_good)["ask_count"] == 2

    # Deleting one selected material invalidates the selected-material answer scope.
    deleted = client.delete(f"/api/v1/contents/{mat_b[0]}", headers=headers)
    assert deleted.status_code == 200, deleted.text
    assert_invalidated(content_entry, 3)
    assert_preserved(legacy_good, "旧有效答案", 2, 1)

    # Asking the legacy invalid question never hits the empty entry; valid legacy still works.
    async def fake_search(self, query, kb_id=None, mode="hybrid", top_k=10):
        return [SearchHit(
            point_id=mat_a[1], title="旧A资料知识点", content="旧A资料知识点正文",
            score=0.9, content_id=mat_a[0], kb_id=kb["id"], content_title="旧A资料",
        )]

    async def fake_answer(self, question, context):
        return "模型重新回答"

    monkeypatch.setattr(SearchService, "search_documents", fake_search)
    monkeypatch.setattr(AIService, "answer", fake_answer)
    bad = client.post(
        "/api/v1/points/ask",
        headers=headers,
        json={"question": "旧失效问题？", "kb_id": kb["id"]},
    )
    assert bad.status_code == 200, bad.text
    data = bad.json()["data"]
    assert data["wiki_hit"] is False
    assert data["wiki_created"] is True
    assert data["answer"] == "模型重新回答"
    # Threshold default is 5: ask_count 4 -> 5, so this successful answer publishes.
    assert read_entry(legacy_bad)["ask_count"] == 5
    assert read_entry(legacy_bad)["is_published"] is True
    good = client.post(
        "/api/v1/points/ask",
        headers=headers,
        json={"question": "旧有效问题？", "kb_id": kb["id"]},
    )
    assert good.status_code == 200, good.text
    assert good.json()["data"]["wiki_hit"] is True
    assert read_entry(legacy_good)["ask_count"] == 3


def test_export_boundaries_exclude_or_redact_stale_answers(client):
    headers = register_and_login(client, "wiki-export-boundary")
    uid = user_id_of(client, headers)
    kb = create_kb(client, headers, "导出边界库")
    other_kb = create_kb(client, headers, "其他库")
    selected = add_topic(client, headers, kb["id"], "已选章节")
    unselected = add_topic(client, headers, kb["id"], "未选章节")
    p_sel = seed_material(kb["id"], "已选资料")
    p_unsel = seed_material(kb["id"], "未选资料")
    p_other = seed_material(other_kb["id"], "其他库资料")
    place_point(client, headers, kb["id"], p_sel[1], selected["id"])
    place_point(client, headers, kb["id"], p_unsel[1], unselected["id"])

    seed_wiki(uid, kb["id"], "已选章节有效问答？", "FRESH_SCOPED_ANSWER",
              sources=[source_of(kb["id"], p_sel)],
              query_scope=topic_scope(kb["id"], selected["id"]))
    seed_wiki(uid, kb["id"], "整库有效问答？", "FRESH_WHOLE_ANSWER",
              sources=[source_of(kb["id"], p_sel)])
    seed_wiki(uid, kb["id"], "已选章节过期问答？", "STALE_SCOPED_ANSWER",
              sources=[source_of(kb["id"], p_unsel)],
              query_scope=topic_scope(kb["id"], selected["id"]))
    seed_wiki(uid, kb["id"], "已失效问答？", None, sources=[], ask_count=5,
              is_published=False)
    seed_wiki(uid, kb["id"], "候选问答？", "CANDIDATE_ANSWER", sources=[source_of(kb["id"], p_sel)],
              is_published=False)
    seed_wiki(uid, other_kb["id"], "别库问答？", "OTHER_LIB_ANSWER",
              sources=[source_of(other_kb["id"], p_other)])

    def export(payload):
        response = client.post("/api/v1/exports", headers=headers, json=payload)
        assert response.status_code == 200, response.text
        with ZipFile(io.BytesIO(response.content)) as archive:
            return {
                name: archive.read(name).decode("utf-8")
                for name in archive.namelist()
            }

    # Whole-library full notes include only valid published answers.
    files = export({
        "kb_ids": [kb["id"]],
        "format": "full_notes",
        "include_wiki": True,
    })
    md = files[f"{kb['id']}/knowledge.md"]
    assert "FRESH_SCOPED_ANSWER" in md
    assert "FRESH_WHOLE_ANSWER" in md
    for forbidden in (
        "STALE_SCOPED_ANSWER",
        "CANDIDATE_ANSWER",
        "OTHER_LIB_ANSWER",
    ):
        assert forbidden not in md
    assert "已选章节过期问答？" not in md

    # Structured and legacy Markdown exports never carry a stale/out-of-scope answer.
    files_json = export({"kb_ids": [kb["id"]], "format": "json"})
    data = json.loads(files_json[f"{kb['id']}/knowledge.json"])
    wiki = {entry["question"]: entry for entry in data["wiki"]}
    assert wiki["已选章节有效问答？"]["answer"] == "FRESH_SCOPED_ANSWER"
    assert wiki["已选章节过期问答？"]["answer"] is None
    assert wiki["已选章节过期问答？"]["sources"] == []
    assert wiki["已选章节过期问答？"]["is_published"] is False
    assert wiki["已选章节过期问答？"]["ask_count"] == 5
    assert "STALE_SCOPED_ANSWER" not in files_json[f"{kb['id']}/knowledge.json"]

    files_md = export({"kb_ids": [kb["id"]], "format": "markdown"})
    legacy_md = files_md[f"{kb['id']}/knowledge.md"]
    assert "FRESH_SCOPED_ANSWER" in legacy_md
    assert "STALE_SCOPED_ANSWER" not in legacy_md

    # Scoped chapter export includes only selected-scope valid answers.
    files_scoped = export({
        "kb_ids": [kb["id"]],
        "format": "full_notes",
        "topic_ids": {kb["id"]: [selected["id"]]},
        "include_wiki": True,
    })
    scoped_md = files_scoped[f"{kb['id']}/knowledge.md"]
    assert "FRESH_SCOPED_ANSWER" in scoped_md
    assert "FRESH_WHOLE_ANSWER" not in scoped_md
    assert "STALE_SCOPED_ANSWER" not in scoped_md

    # After a real source edit, the old answer disappears from every export format.
    edited = client.patch(
        f"/api/v1/points/{p_sel[1]}",
        headers=headers,
        json={"content": "已选资料新正文", "expected_version": 0},
    )
    assert edited.status_code == 200, edited.text
    files_after = export({
        "kb_ids": [kb["id"]],
        "format": "full_notes",
        "include_wiki": True,
    })
    after_md = files_after[f"{kb['id']}/knowledge.md"]
    assert "FRESH_SCOPED_ANSWER" not in after_md
    assert "FRESH_WHOLE_ANSWER" not in after_md
    assert "STALE_SCOPED_ANSWER" not in after_md
