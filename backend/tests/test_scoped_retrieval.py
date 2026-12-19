import asyncio
from types import SimpleNamespace

from sqlalchemy import select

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


def seed_material(kb_id, material_title, distilled, point_title, point_content):
    async def run():
        async with async_session_factory() as db:
            item = ContentItem(
                kb_id=kb_id,
                title=material_title,
                original_text=material_title + " 原文",
                distilled_text=distilled,
                source_type="text",
                status="processed",
            )
            db.add(item)
            await db.flush()
            point = KnowledgePoint(
                kb_id=kb_id,
                content_id=item.id,
                title=point_title,
                content=point_content,
            )
            db.add(point)
            await db.commit()
            return str(item.id), str(point.id)

    return asyncio.run(run())


def create_empty_folder(client, headers, name="空文件夹"):
    response = client.post("/api/v1/folders", headers=headers, json={"name": name})
    assert response.status_code == 200, response.text
    return response.json()["data"]


def test_selected_materials_scope_is_strict_and_wiki_is_isolated(client, monkeypatch):
    owner = register_and_login(client, "selected-sources-owner")
    kb_a = create_kb(client, owner, "资料库 A")
    kb_b = create_kb(client, owner, "资料库 B")
    outsider = register_and_login(client, "selected-sources-outsider")
    kb_out = create_kb(client, outsider, "外部库")
    a1_content, a1_point = seed_material(
        kb_a["id"], "资料甲", "共同主题资料甲", "共同主题甲", "甲内容"
    )
    a2_content, a2_point = seed_material(
        kb_a["id"], "资料甲二", "共同主题资料甲二", "共同主题甲二", "甲二内容"
    )
    b1_content, b1_point = seed_material(
        kb_b["id"], "资料乙", "共同主题资料乙", "共同主题乙", "乙内容"
    )
    out_content, _ = seed_material(
        kb_out["id"], "外部资料", "共同主题外部", "共同主题外部", "外部内容"
    )

    search = lambda payload: client.post("/api/v1/search", headers=owner, json=payload)
    one = search({"query": "共同主题", "content_ids": [a1_content], "mode": "keyword"})
    assert one.status_code == 200, one.text
    data = one.json()["data"]
    assert [hit["point_id"] for hit in data] == [a1_point]
    assert data[0]["content_title"] == "资料甲"

    multiple = search(
        {
            "query": "共同主题",
            "content_ids": [b1_content, a1_content, a1_content],
            "mode": "keyword",
        }
    )
    assert multiple.status_code == 200, multiple.text
    assert {hit["point_id"] for hit in multiple.json()["data"]} == {
        a1_point,
        b1_point,
    }

    empty_ids = search({"query": "共同主题", "content_ids": [], "mode": "keyword"})
    assert empty_ids.status_code == 422
    mixed = search(
        {
            "query": "共同主题",
            "content_ids": [a1_content, "missing-content"],
            "mode": "keyword",
        }
    )
    assert mixed.status_code == 404
    foreign = search(
        {"query": "共同主题", "content_ids": [out_content], "mode": "keyword"}
    )
    assert foreign.status_code == 404
    combined = search(
        {
            "query": "共同主题",
            "content_ids": [a1_content],
            "kb_id": kb_a["id"],
            "mode": "keyword",
        }
    )
    assert combined.status_code == 422
    empty_folder = create_empty_folder(client, owner)
    folder_search = search(
        {"query": "共同主题", "folder_id": empty_folder["id"], "mode": "keyword"}
    )
    assert folder_search.status_code == 200
    assert folder_search.json()["data"] == []

    captured_contexts = []

    async def fake_answer(self, question, context):
        captured_contexts.append(context)
        return "基于所选资料回答"

    monkeypatch.setattr("app.services.ai_service.AIService.answer", fake_answer)
    monkeypatch.setattr(settings, "llm_wiki_publish_threshold", 1)

    def ask(payload):
        return client.post(
            "/api/v1/points/ask",
            headers=owner,
            json={"question": "共同主题是什么？", **payload},
        )

    first = ask({"content_ids": [a1_content]})
    assert first.status_code == 200, first.text
    first_data = first.json()["data"]
    assert first_data["answer_source"] == "rag"
    assert first_data["wiki_hit"] is False
    assert [source["point_id"] for source in first_data["sources"]] == [a1_point]
    assert first_data["sources"][0]["content_title"] == "资料甲"
    assert "甲内容" in captured_contexts[-1]
    assert "甲二内容" not in captured_contexts[-1]
    assert "乙内容" not in captured_contexts[-1]

    calls_before_reuse = len(captured_contexts)
    reused = ask({"content_ids": [a1_content]})
    assert reused.status_code == 200, reused.text
    reused_data = reused.json()["data"]
    assert reused_data["answer_source"] == "wiki"
    assert reused_data["wiki_hit"] is True
    assert [source["point_id"] for source in reused_data["sources"]] == [a1_point]
    assert reused_data["sources"][0]["content_title"] == "资料甲"
    assert len(captured_contexts) == calls_before_reuse

    other_source = ask({"content_ids": [a2_content]})
    assert other_source.status_code == 200, other_source.text
    assert other_source.json()["data"]["wiki_hit"] is False
    assert [source["point_id"] for source in other_source.json()["data"]["sources"]] == [
        a2_point
    ]
    assert "乙内容" not in captured_contexts[-1]

    both_sources = ask({"content_ids": [a1_content, b1_content]})
    assert both_sources.status_code == 200, both_sources.text
    assert both_sources.json()["data"]["wiki_hit"] is False
    assert {source["point_id"] for source in both_sources.json()["data"]["sources"]} == {
        a1_point,
        b1_point,
    }

    single_library = ask({"kb_id": kb_a["id"]})
    assert single_library.status_code == 200, single_library.text
    assert single_library.json()["data"]["wiki_hit"] is False
    assert {
        source["point_id"] for source in single_library.json()["data"]["sources"]
    } == {a1_point, a2_point}

    calls_before_invalid = len(captured_contexts)
    assert ask({"content_ids": []}).status_code == 422
    assert ask({"content_ids": ["missing-content"]}).status_code == 404
    assert ask({"content_ids": [out_content]}).status_code == 404
    assert ask({"content_ids": [a1_content], "kb_id": kb_a["id"]}).status_code == 422
    assert len(captured_contexts) == calls_before_invalid

    empty_ask = ask({"folder_id": empty_folder["id"]})
    assert empty_ask.status_code == 200, empty_ask.text
    empty_data = empty_ask.json()["data"]
    assert empty_data["sources"] == []
    assert empty_data["wiki_hit"] is False
    assert "没有找到" in empty_data["answer"]
    assert len(captured_contexts) == calls_before_invalid

    # A merged/expired selected material is rejected as a stale scope rather
    # than expanded to another material.
    async def merge_a1():
        async with async_session_factory() as db:
            item = await db.get(ContentItem, a1_content)
            item.merge_status = "merged"
            await db.commit()

    asyncio.run(merge_a1())
    expired = ask({"content_ids": [a1_content]})
    assert expired.status_code == 422
    assert len(captured_contexts) == calls_before_invalid


def test_wiki_reuse_rejects_stored_sources_outside_current_scope(client, monkeypatch):
    headers = register_and_login(client, "wiki-scope-owner")
    kb_a = create_kb(client, headers, "范围 A")
    kb_b = create_kb(client, headers, "范围 B")
    content_a, point_a = seed_material(
        kb_a["id"], "A资料", "颜色知识A", "颜色A", "范围A的内容"
    )
    content_b, point_b = seed_material(
        kb_b["id"], "B资料", "颜色知识B", "颜色B", "范围B的内容"
    )
    user_id = client.get("/api/v1/auth/me", headers=headers).json()["data"]["id"]
    from app.models.wiki_entry import WikiEntry
    from app.services.wiki_service import normalize_question, question_hash

    question = "颜色知识是什么？"
    normalized = normalize_question(question)

    async def seed_bad_wiki():
        async with async_session_factory() as db:
            db.add(
                WikiEntry(
                    user_id=user_id,
                    kb_id=kb_a["id"],
                    scope_key=kb_a["id"],
                    query_scope={},
                    question=question,
                    normalized_question=normalized,
                    question_hash=question_hash(normalized),
                    answer="越界旧答案",
                    sources=[
                        {
                            "point_id": point_b,
                            "title": "颜色B",
                            "content": "范围B的内容",
                            "score": 0.9,
                            "content_id": content_b,
                            "kb_id": kb_b["id"],
                        }
                    ],
                    ask_count=3,
                    is_published=True,
                )
            )
            await db.commit()

    asyncio.run(seed_bad_wiki())
    contexts = []

    async def fake_answer(self, _question, context):
        contexts.append(context)
        return "重新按范围生成的回答"

    monkeypatch.setattr("app.services.ai_service.AIService.answer", fake_answer)
    monkeypatch.setattr(settings, "llm_wiki_publish_threshold", 1)
    response = client.post(
        "/api/v1/points/ask",
        headers=headers,
        json={"question": question, "kb_id": kb_a["id"]},
    )
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["wiki_hit"] is False
    assert data["answer"] == "重新按范围生成的回答"
    assert [source["point_id"] for source in data["sources"]] == [point_a]
    assert "范围A的内容" in contexts[-1]
    assert "范围B的内容" not in contexts[-1]

    # Same check for an explicitly selected-material wiki entry whose stored
    # source was replaced with a different material outside the selection.
    first = client.post(
        "/api/v1/points/ask",
        headers=headers,
        json={"question": "颜色A是什么？", "content_ids": [content_a]},
    )
    assert first.status_code == 200, first.text
    assert first.json()["data"]["wiki_hit"] is False
    assert [source["point_id"] for source in first.json()["data"]["sources"]] == [
        point_a
    ]

    async def tamper_sources():
        async with async_session_factory() as db:
            rows = list(
                await db.scalars(
                    select(WikiEntry).where(
                        WikiEntry.user_id == user_id,
                        WikiEntry.question == "颜色A是什么？",
                    )
                )
            )
            assert len(rows) == 1
            rows[0].answer = "越界资料答案"
            rows[0].sources = [
                {
                    "point_id": point_b,
                    "title": "颜色B",
                    "content": "范围B的内容",
                    "score": 0.9,
                    "content_id": content_b,
                    "kb_id": kb_b["id"],
                }
            ]
            rows[0].is_published = True
            await db.commit()

    asyncio.run(tamper_sources())
    calls_before = len(contexts)
    again = client.post(
        "/api/v1/points/ask",
        headers=headers,
        json={"question": "颜色A是什么？", "content_ids": [content_a]},
    )
    assert again.status_code == 200, again.text
    data = again.json()["data"]
    assert data["wiki_hit"] is False
    assert [source["point_id"] for source in data["sources"]] == [point_a]
    assert len(contexts) == calls_before + 1


def test_empty_and_unverifiable_legacy_wiki_is_not_reused(client, monkeypatch):
    from app.models.wiki_entry import WikiEntry
    from app.services.folder_service import FolderService
    from app.services.wiki_service import WikiService, normalize_question, question_hash

    headers = register_and_login(client, "legacy-reuse-owner")
    library = create_kb(client, headers, "A")
    folder = create_empty_folder(client, headers)
    user_id = client.get("/api/v1/auth/me", headers=headers).json()["data"]["id"]
    content, point = seed_material(
        library["id"], "Legacy material", "color", "color A", "alpha"
    )

    async def seed():
        async with async_session_factory() as db:
            empty_scope = await FolderService(db).resolve_scope(
                user_id, folder_id=folder["id"]
            )
            empty_entry = (
                await WikiService(db).record_and_lookup(
                    user_id, "empty question", None, empty_scope
                )
            ).entry
            empty_entry.answer = "legacy unsupported answer"
            empty_entry.is_published = True
            empty_entry.sources = []
            valid_q = normalize_question("legacy question")
            db.add(
                WikiEntry(
                    user_id=user_id,
                    kb_id=library["id"],
                    scope_key=library["id"],
                    query_scope={},
                    question="legacy question",
                    normalized_question=valid_q,
                    question_hash=question_hash(valid_q),
                    answer="legacy supported answer",
                    is_published=True,
                    ask_count=3,
                    sources=[
                        {
                            "point_id": point,
                            "title": "color A",
                            "content": "alpha",
                            "content_id": content,
                            "kb_id": library["id"],
                        }
                    ],
                )
            )
            partial_q = normalize_question("partial question")
            db.add(
                WikiEntry(
                    user_id=user_id,
                    kb_id=library["id"],
                    scope_key=library["id"],
                    query_scope={},
                    question="partial question",
                    normalized_question=partial_q,
                    question_hash=question_hash(partial_q),
                    answer="partial stale answer",
                    is_published=True,
                    ask_count=3,
                    sources=[
                        {
                            "point_id": point,
                            "title": "color A",
                            "content": "alpha",
                            "content_id": content,
                            "kb_id": library["id"],
                        },
                        {
                            "point_id": "missing-point",
                            "title": "missing",
                            "content": "gone",
                            "content_id": "missing-content",
                            "kb_id": library["id"],
                        },
                    ],
                )
            )
            sourceless_q = normalize_question("sourceless question")
            db.add(
                WikiEntry(
                    user_id=user_id,
                    kb_id=library["id"],
                    scope_key=library["id"],
                    query_scope={},
                    question="sourceless question",
                    normalized_question=sourceless_q,
                    question_hash=question_hash(sourceless_q),
                    answer="sourceless stale answer",
                    is_published=True,
                    ask_count=3,
                    sources=[],
                )
            )
            await db.commit()

    asyncio.run(seed())
    model_calls = []

    async def fake_answer(self, question, context):
        model_calls.append((question, context))
        return "fresh model answer"

    monkeypatch.setattr("app.services.ai_service.AIService.answer", fake_answer)

    def ask(question, **scope):
        response = client.post(
            "/api/v1/points/ask",
            headers=headers,
            json={"question": question, **scope},
        )
        assert response.status_code == 200, response.text
        return response.json()["data"]

    good = ask("legacy question", kb_id=library["id"])
    assert good["wiki_hit"] is True
    assert good["answer"] == "legacy supported answer"
    assert [source["point_id"] for source in good["sources"]] == [point]
    assert good["sources"][0]["content_title"] is None
    assert model_calls == []

    calls_before_empty = len(model_calls)
    empty = ask("empty question", folder_id=folder["id"])
    assert empty["wiki_hit"] is False
    assert empty["sources"] == []
    assert "legacy unsupported answer" not in empty["answer"]
    assert len(model_calls) == calls_before_empty

    partial = ask("partial question", kb_id=library["id"])
    assert partial["wiki_hit"] is False
    assert partial["answer"] != "partial stale answer"
    assert [source["point_id"] for source in partial["sources"]] == [point]

    sourceless = ask("sourceless question", kb_id=library["id"])
    assert sourceless["wiki_hit"] is False
    assert sourceless["answer"] != "sourceless stale answer"
    assert [source["point_id"] for source in sourceless["sources"]] == [point]


def test_model_degradation_never_saves_or_advances_wiki_and_retry_recovers(
    client, monkeypatch
):
    from app.models.wiki_entry import WikiEntry

    headers = register_and_login(client, "degraded-model-owner")
    library = create_kb(client, headers, "Library")
    content, _ = seed_material(
        library["id"], "Material", "color", "color note", "sentinel text"
    )
    user_id = client.get("/api/v1/auth/me", headers=headers).json()["data"]["id"]
    state = {"fail": True, "calls": 0}

    class Model:
        async def complete(self, prompt, **kwargs):
            state["calls"] += 1
            if state["fail"]:
                raise RuntimeError("synthetic provider unavailable")
            return SimpleNamespace(content=f"model answer {state['calls']}")

        async def embed(self, text):
            raise RuntimeError("synthetic embedding unavailable")

    monkeypatch.setattr(
        "app.api.v1.knowledge_points.get_user_llm_router", scoped_router(Model())
    )
    monkeypatch.setattr(settings, "llm_wiki_publish_threshold", 1)

    payload = {
        "question": "color",
        "content_ids": [content],
    }

    def ask(question="color", content_ids=None):
        response = client.post(
            "/api/v1/points/ask",
            headers=headers,
            json={
                "question": question,
                "content_ids": content_ids if content_ids is not None else [content],
            },
        )
        assert response.status_code == 200, response.text
        return response.json()["data"]

    first = ask()
    assert first["answer_degraded"] is True
    assert first["answer_source"] == "rag"
    assert first["wiki_hit"] is False
    assert first["wiki_created"] is False
    assert first["ask_count"] == 0
    assert "sentinel text" in first["answer"]
    assert "未由模型综合" in first["answer"]
    assert state["calls"] == 1

    async def entries(question="color"):
        async with async_session_factory() as db:
            return list(
                await db.scalars(
                    select(WikiEntry).where(
                        WikiEntry.user_id == user_id,
                        WikiEntry.question == question,
                    )
                )
            )

    assert asyncio.run(entries()) == []
    second = ask()
    assert second["answer_degraded"] is True
    assert second["ask_count"] == 0
    assert state["calls"] == 2
    assert asyncio.run(entries()) == []

    state["fail"] = False
    recovered = ask()
    assert recovered["answer_degraded"] is False
    assert recovered["wiki_created"] is True
    assert recovered["wiki_hit"] is False
    assert recovered["ask_count"] == 1
    assert recovered["answer"] == f"model answer {state['calls']}"
    rows = asyncio.run(entries())
    assert len(rows) == 1
    assert rows[0].is_published is True
    assert rows[0].ask_count == 1
    assert rows[0].answer == recovered["answer"]

    reused = ask()
    assert reused["wiki_hit"] is True
    assert reused["answer_degraded"] is False
    assert reused["ask_count"] == 2
    assert state["calls"] == 3

    monkeypatch.setattr(settings, "llm_wiki_publish_threshold", 2)
    candidate_question = "color existing candidate"
    existing = ask(candidate_question)
    assert existing["answer_degraded"] is False
    assert existing["ask_count"] == 1
    existing_rows = asyncio.run(entries(candidate_question))
    assert len(existing_rows) == 1
    existing_id = existing_rows[0].id
    original_answer = existing_rows[0].answer
    original_sources = list(existing_rows[0].sources)
    assert existing_rows[0].is_published is False
    calls_before_failure = state["calls"]

    state["fail"] = True
    failed = ask(candidate_question)
    assert failed["answer_degraded"] is True
    assert failed["wiki_created"] is False
    assert failed["wiki_hit"] is False
    assert state["calls"] == calls_before_failure + 1
    failed_rows = asyncio.run(entries(candidate_question))
    assert len(failed_rows) == 1
    assert failed_rows[0].id == existing_id
    assert failed_rows[0].ask_count == 1
    assert failed_rows[0].answer == original_answer
    assert failed_rows[0].sources == original_sources
    assert failed_rows[0].is_published is False

    state["fail"] = False
    retried = ask(candidate_question)
    assert retried["answer_degraded"] is False
    assert retried["wiki_created"] is True
    assert retried["ask_count"] == 2
    assert retried["answer"] == f"model answer {state['calls']}"
    retried_rows = asyncio.run(entries(candidate_question))
    assert len(retried_rows) == 1
    assert retried_rows[0].ask_count == 2
    assert retried_rows[0].is_published is True
    assert retried_rows[0].answer == retried["answer"]
