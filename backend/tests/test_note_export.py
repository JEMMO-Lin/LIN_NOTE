import asyncio
import hashlib
import io
import json
from zipfile import ZipFile

from sqlalchemy import select

from app.core.database import async_session_factory
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from app.models.organization import (
    KnowledgeTag,
    PointTag,
    TopicSummary,
)
from app.models.wiki_entry import WikiEntry
from app.services.point_reconciliation_service import normalize_label
from test_api_workflows import register_and_login
from test_topics import add_topic, tree


def make_kb(client, headers, name, *, description=None, tags=None):
    payload = {"name": name}
    if description is not None:
        payload["description"] = description
    if tags is not None:
        payload["tags"] = tags
    response = client.post("/api/v1/kb", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def user_id_of(client, headers):
    response = client.get("/api/v1/auth/me", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["data"]["id"]


def add_topic_at(
    client,
    headers,
    kb_id,
    name,
    *,
    parent_id=None,
    position=0,
    description="",
):
    response = client.post(
        f"/api/v1/organization/kb/{kb_id}/topics",
        headers=headers,
        json={
            "name": name,
            "description": description,
            "parent_id": parent_id,
            "position": position,
            "expected_version": tree(client, headers, kb_id)["version"],
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def place_point(client, headers, kb_id, point_id, topic_id, primary=True):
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


def seed_points(kb_id, user_id, specs):
    async def run():
        async with async_session_factory() as db:
            results = []
            contents = {}
            for spec in specs:
                source_key = spec.get("source_key", spec["title"])
                content = contents.get(source_key)
                if content is None:
                    content = ContentItem(
                        kb_id=kb_id,
                        title=spec.get("source_title", f"来源-{source_key}"),
                        source_type="text",
                        status="processed",
                        original_text=spec.get("original_text", ""),
                        distilled_text=spec.get("distilled_text", spec["content"]),
                        summary=spec.get("summary"),
                        source_url=spec.get("source_url"),
                    )
                    db.add(content)
                    await db.flush()
                    contents[source_key] = content
                point = KnowledgePoint(
                    kb_id=kb_id,
                    content_id=content.id,
                    title=spec["title"],
                    content=spec["content"],
                    importance=spec.get("importance", 0.5),
                )
                db.add(point)
                await db.flush()
                for tag_name in spec.get("tags", []):
                    normalized = normalize_label(tag_name)
                    tag = await db.scalar(
                        select(KnowledgeTag).where(
                            KnowledgeTag.user_id == user_id,
                            KnowledgeTag.normalized_name == normalized,
                        )
                    )
                    if tag is None:
                        tag = KnowledgeTag(
                            user_id=user_id,
                            name=tag_name,
                            normalized_name=normalized,
                        )
                        db.add(tag)
                        await db.flush()
                    db.add(PointTag(point_id=point.id, tag_id=tag.id))
                await db.flush()
                results.append(
                    {
                        "id": str(point.id),
                        "content_id": str(content.id),
                        "title": point.title,
                    }
                )
            await db.commit()
            return results

    return asyncio.run(run())


def seed_summary(topic_id, body, sources):
    async def run():
        async with async_session_factory() as db:
            summary = TopicSummary(
                topic_id=topic_id,
                version=1,
                input_version=0,
                body=body,
                sources=sources,
                dirty=False,
            )
            db.add(summary)
            await db.commit()
            return str(summary.id)

    return asyncio.run(run())


def seed_wiki(
    user_id,
    kb_id,
    question,
    answer,
    *,
    published=True,
    query_scope=None,
    sources=None,
    suffix="",
):
    digest = hashlib.sha256(
        f"{kb_id}-{question}-{suffix}".encode("utf-8")
    ).hexdigest()

    async def run():
        async with async_session_factory() as db:
            entry = WikiEntry(
                user_id=user_id,
                kb_id=kb_id,
                scope_key=f"scope-{digest[:24]}",
                question=question,
                normalized_question=question.casefold(),
                question_hash=digest,
                answer=answer,
                sources=sources or [],
                query_scope=query_scope or {},
                is_published=published,
                ask_count=1,
            )
            db.add(entry)
            await db.commit()
            return str(entry.id)

    return asyncio.run(run())


def export_zip(client, headers, payload):
    response = client.post("/api/v1/exports", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    return ZipFile(io.BytesIO(response.content))


def test_clean_markdown_export_is_readable_ordered_and_preserves_legacy_formats(client):
    headers = register_and_login(client, "note-clean")
    uid = user_id_of(client, headers)
    kb = make_kb(
        client,
        headers,
        "绘画笔记",
        description="绘画学习记录",
        tags=["绘画", "色彩"],
    )
    other = make_kb(client, headers, "其他库")
    other_topic = add_topic(client, headers, other["id"], "其他章节", 0)
    other_point = seed_points(
        other["id"],
        uid,
        [
            {
                "title": "其他库秘密内容",
                "content": "不应泄露的其他库正文",
            }
        ],
    )[0]
    place_point(client, headers, other["id"], other_point["id"], other_topic["id"])

    second = add_topic_at(client, headers, kb["id"], "第二章 练习", position=2)
    first = add_topic_at(client, headers, kb["id"], "第一章 色彩", position=0)
    child = add_topic_at(
        client,
        headers,
        kb["id"],
        "子章节 配色",
        parent_id=first["id"],
        position=0,
    )
    points = seed_points(
        kb["id"],
        uid,
        [
            {
                "title": "高优先级",
                "content": "先出现的内容",
                "importance": 0.9,
                "tags": ["配色", "色彩理论"],
                "source_key": "source-a",
                "source_title": "来源文章",
                "summary": "来源摘要不应出现",
                "source_url": "https://example.com/color",
                "original_text": "原始正文仅用于完整性",
            },
            {
                "title": "低优先级",
                "content": "后出现的内容",
                "importance": 0.2,
            },
            {
                "title": 'C++、C# 与 <标签> & 特殊字符 "引号"',
                "content": "含 # 号、*星号*、[方括号] 的正文\n第二行保留",
                "importance": 0.5,
            },
            {
                "title": "重名标题",
                "content": "第二章的重名标题正文",
                "source_key": "source-a",
            },
            {
                "title": "未归类知识点",
                "content": "没有章节的正文",
            },
        ],
    )
    high, low, special, duplicate, unplaced = points
    for point in (high, low, special):
        place_point(client, headers, kb["id"], point["id"], child["id"])
    place_point(client, headers, kb["id"], duplicate["id"], second["id"])
    seed_summary(
        child["id"],
        "章节摘要不应出现在纯净笔记",
        [
            {
                "point_id": high["id"],
                "title": high["title"],
                "content_id": high["content_id"],
                "kb_id": kb["id"],
            }
        ],
    )
    seed_wiki(
        uid,
        kb["id"],
        "纯净笔记不应有精选问答？",
        "精选问答答案不应出现在纯净笔记",
    )

    empty = make_kb(client, headers, "空库")
    with export_zip(
        client,
        headers,
        {
            "kb_ids": [kb["id"]],
            "format": "clean_markdown",
            "include_wiki": True,
            "include_tags": True,
            "include_original": True,
        },
    ) as archive:
        assert set(archive.namelist()) == {
            "manifest.json",
            f"{kb['id']}/knowledge.md",
        }
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["format"] == "clean_markdown"
        assert manifest["kb_ids"] == [kb["id"]]
        assert manifest["restorable_backup"] is False
        md = archive.read(f"{kb['id']}/knowledge.md").decode("utf-8")

    assert md.startswith("# 绘画笔记\n")
    assert "## 第一章 色彩" in md
    assert "### 子章节 配色" in md
    assert "#### 高优先级" in md
    assert md.index("#### 高优先级") < md.index("#### 低优先级")
    assert "先出现的内容" in md and "后出现的内容" in md
    assert "## 第二章 练习" in md
    assert md.index("## 第一章 色彩") < md.index("## 第二章 练习")
    assert md.count("重名标题") == 2
    assert "### 重名标题" in md and "#### 重名标题" not in md
    assert '#### C++、C# 与 <标签> & 特殊字符 "引号"' in md
    assert "含 # 号、*星号*、[方括号] 的正文\n第二行保留" in md
    assert md.count("\n## 未归类\n") == 1
    assert md.index("\n## 未归类\n") < md.index("### 未归类知识点")
    assert md.rstrip().endswith("没有章节的正文")
    for forbidden in (
        "**标签**",
        "**来源**",
        "**摘要**",
        "#### 原文",
        "## 精选问答",
        "Wiki",
        "其他库秘密内容",
        "不应泄露的其他库正文",
        "章节摘要不应出现在纯净笔记",
        "来源摘要不应出现",
        "原始正文仅用于完整性",
    ):
        assert forbidden not in md
    for technical_id in (
        kb["id"],
        first["id"],
        child["id"],
        second["id"],
        high["id"],
        high["content_id"],
    ):
        assert technical_id not in md

    with export_zip(
        client, headers, {"kb_ids": [empty["id"]], "format": "clean_markdown"}
    ) as archive:
        assert set(archive.namelist()) == {
            "manifest.json",
            f"{empty['id']}/knowledge.md",
        }
        assert archive.read(f"{empty['id']}/knowledge.md").decode("utf-8").strip() == "# 空库"
        assert f"{empty['id']}/knowledge.json" not in archive.namelist()

    # Old structured JSON and legacy Markdown ZIP shape are unchanged.
    with export_zip(client, headers, {"kb_ids": [kb["id"]]}) as archive:
        assert set(archive.namelist()) == {
            "manifest.json",
            f"{kb['id']}/knowledge.json",
        }
        manifest = json.loads(archive.read("manifest.json"))
        assert set(manifest) == {
            "schema_version",
            "restorable_backup",
            "format",
            "include_original",
            "include_history",
            "kb_ids",
            "folders",
        }
        assert manifest["format"] == "json"
        data = json.loads(archive.read(f"{kb['id']}/knowledge.json"))
        assert data["schema_version"] == "knowflow.organization.v1"
        assert {point["title"] for point in data["points"]} >= {
            "高优先级",
            "重名标题",
            "未归类知识点",
        }
        assert "linked_knowledge" in data and "tags" in data and "wiki" in data

    with export_zip(
        client,
        headers,
        {
            "kb_ids": [kb["id"]],
            "format": "markdown",
            "include_original": True,
        },
    ) as archive:
        assert set(archive.namelist()) == {
            "manifest.json",
            f"{kb['id']}/knowledge.json",
            f"{kb['id']}/knowledge.md",
        }
        legacy_manifest = json.loads(archive.read("manifest.json"))
        assert set(legacy_manifest) == {
            "schema_version",
            "restorable_backup",
            "format",
            "include_original",
            "include_history",
            "kb_ids",
            "folders",
        }
        legacy_md = archive.read(f"{kb['id']}/knowledge.md").decode("utf-8")
        assert "知识内容导出，不支持直接恢复" in legacy_md
        assert "原始正文仅用于完整性" in legacy_md
        assert f"知识点 {high['id']}" in legacy_md


def test_full_notes_privacy_defaults_and_optional_extras(client):
    headers = register_and_login(client, "note-full")
    uid = user_id_of(client, headers)
    kb = make_kb(
        client,
        headers,
        "完整笔记",
        description="完整学习笔记库描述",
        tags=["绘画总标签"],
    )
    foreign_kb = make_kb(client, headers, "关联来源库")
    foreign_topic = add_topic(client, headers, foreign_kb["id"], "跨库章节", 0)
    foreign_point = seed_points(
        foreign_kb["id"],
        uid,
        [{"title": "跨库秘密点", "content": "其他库不应泄露的正文"}],
    )[0]
    root = add_topic_at(
        client,
        headers,
        kb["id"],
        "色彩基础",
        position=0,
        description="色彩学习的基本概念",
    )
    child = add_topic_at(
        client,
        headers,
        kb["id"],
        "配色",
        parent_id=root["id"],
        position=0,
        description="配色方法",
    )
    other = add_topic_at(client, headers, kb["id"], "构图", position=1)
    first, second, unplaced = seed_points(
        kb["id"],
        uid,
        [
            {
                "title": "互补色搭配",
                "content": "选择色相环中相对的色相。",
                "importance": 0.9,
                "tags": ["配色", "色彩理论"],
                "source_key": "source-color",
                "source_title": "绘画思维改善料理摆盘",
                "summary": "保存的资料摘要",
                "source_url": "https://example.com/color",
                "original_text": "原始正文：仅勾选原文才出现",
            },
            {
                "title": "三分法构图",
                "content": "将画面分为九宫格。",
                "importance": 0.8,
                "tags": ["构图标签"],
                "source_key": "source-layout",
                "source_title": "构图文章",
                "summary": "构图资料摘要",
                "source_url": "https://example.com/layout",
                "original_text": "构图原始正文",
            },
            {
                "title": "未归类补充",
                "content": "完整笔记整库时出现的未归类正文",
            },
        ],
    )
    place_point(client, headers, kb["id"], first["id"], child["id"])
    place_point(client, headers, kb["id"], second["id"], other["id"])
    place_cross(
        client,
        headers,
        foreign_kb["id"],
        kb["id"],
        foreign_point["id"],
        root["id"],
    )
    seed_summary(
        root["id"],
        "本章梳理色彩搭配与练习重点。",
        [
            {
                "point_id": first["id"],
                "title": first["title"],
                "content_id": first["content_id"],
                "kb_id": kb["id"],
            }
        ],
    )
    seed_summary(
        other["id"],
        "构图章节摘要。",
        [
            {
                "point_id": second["id"],
                "title": second["title"],
                "content_id": second["content_id"],
                "kb_id": kb["id"],
            }
        ],
    )
    first_source = {
        "point_id": first["id"],
        "title": first["title"],
        "content_id": first["content_id"],
        "kb_id": kb["id"],
    }
    second_source = {
        "point_id": second["id"],
        "title": second["title"],
        "content_id": second["content_id"],
        "kb_id": kb["id"],
    }
    whole_wiki = seed_wiki(
        uid,
        kb["id"],
        "如何选择互补色？",
        "选择色相环中相对的色相并控制面积比例。",
        sources=[first_source],
        suffix="whole",
    )
    root_wiki = seed_wiki(
        uid,
        kb["id"],
        "配色有哪些方法？",
        "可以参考色相环和面积比例。",
        query_scope={
            "kb_ids": [kb["id"]],
            "topic_id": root["id"],
            "include_descendants": True,
        },
        sources=[first_source],
        suffix="root",
    )
    other_wiki = seed_wiki(
        uid,
        kb["id"],
        "构图有什么技巧？",
        "三分法适合安排视觉重点。",
        query_scope={
            "kb_ids": [kb["id"]],
            "topic_id": other["id"],
            "include_descendants": True,
        },
        sources=[second_source],
        suffix="other",
    )
    candidate_id = seed_wiki(
        uid,
        kb["id"],
        "候选问题不应出现？",
        "候选答案不应出现",
        published=False,
        suffix="candidate",
    )

    # Defaults: summaries/citation titles included, all sensitive extras omitted.
    with export_zip(
        client, headers, {"kb_ids": [kb["id"]], "format": "full_notes"}
    ) as archive:
        assert set(archive.namelist()) == {
            "manifest.json",
            f"{kb['id']}/knowledge.md",
        }
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["format"] == "full_notes"
        assert manifest["include_summaries"] is True
        assert manifest["include_wiki"] is False
        assert manifest["include_sources"] is False
        assert manifest["include_tags"] is False
        assert manifest["include_original"] is False
        default_md = archive.read(f"{kb['id']}/knowledge.md").decode("utf-8")

    assert default_md.startswith("# 完整笔记\n")
    assert "完整学习笔记库描述" in default_md
    assert "色彩学习的基本概念" in default_md
    assert "本章梳理色彩搭配与练习重点。" in default_md
    assert "**引用**：互补色搭配" in default_md
    assert "选择色相环中相对的色相。" in default_md
    assert "完整笔记整库时出现的未归类正文" in default_md
    assert default_md.index("## 色彩基础") < default_md.index("### 配色")
    assert default_md.index("### 配色") < default_md.index("## 构图")
    for forbidden in (
        "绘画总标签",
        "配色",
        "色彩理论",
        "构图标签",
        "保存的资料摘要",
        "https://example.com/color",
        "原始正文：仅勾选原文才出现",
        "## 精选问答",
        "如何选择互补色？",
        "配色有哪些方法？",
        "构图有什么技巧？",
        "候选问题不应出现",
        "跨库秘密点",
        "其他库不应泄露的正文",
    ):
        if forbidden == "配色":
            # "配色" is also a chapter name and citation target; ensure so it appears.
            assert "### 配色" in default_md
            continue
        assert forbidden not in default_md
    for technical_id in (
        kb["id"],
        root["id"],
        child["id"],
        other["id"],
        first["id"],
        first["content_id"],
        whole_wiki,
        root_wiki,
        other_wiki,
        candidate_id,
    ):
        assert technical_id not in default_md

    # Summaries can be turned off while points/descriptions remain.
    with export_zip(
        client,
        headers,
        {
            "kb_ids": [kb["id"]],
            "format": "full_notes",
            "include_summaries": False,
        },
    ) as archive:
        no_summary_md = archive.read(f"{kb['id']}/knowledge.md").decode("utf-8")
    assert "本章梳理色彩搭配与练习重点。" not in no_summary_md
    assert "构图章节摘要。" not in no_summary_md
    assert "**引用**：互补色搭配" not in no_summary_md
    assert "选择色相环中相对的色相。" in no_summary_md

    # All optional sensitive extras are opt-in and stay within this library.
    with export_zip(
        client,
        headers,
        {
            "kb_ids": [kb["id"]],
            "format": "full_notes",
            "include_wiki": True,
            "include_sources": True,
            "include_tags": True,
            "include_original": True,
        },
    ) as archive:
        full_md = archive.read(f"{kb['id']}/knowledge.md").decode("utf-8")
    for expected in (
        "绘画总标签",
        "**标签**：色彩理论、配色",
        "**标签**：构图标签",
        "**来源**：绘画思维改善料理摆盘",
        "https://example.com/color",
        "保存的资料摘要",
        "原始正文：仅勾选原文才出现",
        "构图原始正文",
        "## 精选问答",
        "### 如何选择互补色？",
        "选择色相环中相对的色相并控制面积比例。",
        "### 配色有哪些方法？",
        "### 构图有什么技巧？",
        "**引用**：互补色搭配",
    ):
        assert expected in full_md
    assert "候选问题不应出现" not in full_md
    assert "候选答案不应出现" not in full_md
    assert "跨库秘密点" not in full_md
    assert "其他库不应泄露的正文" not in full_md
    for technical_id in (kb["id"], first["id"], first["content_id"], whole_wiki):
        assert technical_id not in full_md

    # Chapter scope also scopes optional wiki entries and excludes unclassified.
    with export_zip(
        client,
        headers,
        {
            "kb_ids": [kb["id"]],
            "format": "full_notes",
            "include_wiki": True,
            "topic_ids": {kb["id"]: [root["id"]]},
        },
    ) as archive:
        scoped_md = archive.read(f"{kb['id']}/knowledge.md").decode("utf-8")
    assert "## 色彩基础" in scoped_md and "### 配色" in scoped_md
    assert "选择色相环中相对的色相。" in scoped_md
    assert "## 构图" not in scoped_md
    assert "将画面分为九宫格。" not in scoped_md
    assert "未归类补充" not in scoped_md
    assert "## 未归类" not in scoped_md
    assert "如何选择互补色？" not in scoped_md
    assert "配色有哪些方法？" in scoped_md
    assert "构图有什么技巧？" not in scoped_md


def test_topic_scope_includes_descendants_excludes_unclassified_and_rejects_empty(client):
    headers = register_and_login(client, "note-scope")
    uid = user_id_of(client, headers)
    kb = make_kb(client, headers, "章节范围库")
    other_kb = make_kb(client, headers, "另一个库")
    foreign_topic = add_topic(client, headers, other_kb["id"], "别库章节", 0)

    root = add_topic_at(client, headers, kb["id"], "根章节", position=0)
    child = add_topic_at(
        client,
        headers,
        kb["id"],
        "子章节",
        parent_id=root["id"],
        position=0,
    )
    grandchild = add_topic_at(
        client,
        headers,
        kb["id"],
        "孙章节",
        parent_id=child["id"],
        position=0,
    )
    sibling = add_topic_at(client, headers, kb["id"], "另一根章节", position=1)
    root_point, child_point, grand_point, sibling_point, unplaced = seed_points(
        kb["id"],
        uid,
        [
            {"title": "根知识点", "content": "根内容", "importance": 0.9},
            {"title": "子知识点", "content": "子内容", "importance": 0.8},
            {"title": "孙知识点", "content": "孙内容", "importance": 0.7},
            {"title": "另一根知识点", "content": "另一根内容", "importance": 0.6},
            {"title": "未归类点", "content": "未归类内容", "importance": 0.5},
        ],
    )
    place_point(client, headers, kb["id"], root_point["id"], root["id"])
    place_point(client, headers, kb["id"], child_point["id"], child["id"])
    place_point(client, headers, kb["id"], grand_point["id"], grandchild["id"])
    place_point(client, headers, kb["id"], sibling_point["id"], sibling["id"])

    # Selecting a parent includes all descendants and excludes other branches/unclassified.
    with export_zip(
        client,
        headers,
        {
            "kb_ids": [kb["id"]],
            "format": "clean_markdown",
            "topic_ids": {kb["id"]: [root["id"]]},
        },
    ) as archive:
        root_md = archive.read(f"{kb["id"]}/knowledge.md").decode("utf-8")
    assert "## 根章节" in root_md
    assert "### 子章节" in root_md
    assert "#### 孙章节" in root_md
    assert "根内容" in root_md and "子内容" in root_md and "孙内容" in root_md
    assert "另一根章节" not in root_md and "另一根内容" not in root_md
    assert "未归类" not in root_md and "未归类内容" not in root_md

    # Selecting a child promotes it to a top-level heading without pulling ancestors/siblings.
    with export_zip(
        client,
        headers,
        {
            "kb_ids": [kb["id"]],
            "format": "clean_markdown",
            "topic_ids": {kb["id"]: [child["id"]]},
        },
    ) as archive:
        child_md = archive.read(f"{kb["id"]}/knowledge.md").decode("utf-8")
    assert "# 章节范围库\n\n## 子章节" in child_md
    assert "### 孙章节" in child_md
    assert "根章节" not in child_md and "根内容" not in child_md
    assert "另一根章节" not in child_md and "未归类" not in child_md

    # Whole-library scope includes all chapters and unclassified points.
    with export_zip(
        client,
        headers,
        {"kb_ids": [kb["id"]], "format": "clean_markdown"},
    ) as archive:
        whole_md = archive.read(f"{kb["id"]}/knowledge.md").decode("utf-8")
    assert "## 根章节" in whole_md and "## 另一根章节" in whole_md
    assert "## 未归类" in whole_md and "未归类内容" in whole_md

    invalid_payloads = [
        {"kb_ids": [kb["id"]], "format": "clean_markdown", "topic_ids": {}},
        {"kb_ids": [kb["id"]], "format": "clean_markdown", "topic_ids": {kb["id"]: []}},
        {
            "kb_ids": [kb["id"]],
            "format": "clean_markdown",
            "topic_ids": {kb["id"]: ["00000000-0000-0000-0000-000000000000"]},
        },
        {
            "kb_ids": [kb["id"]],
            "format": "clean_markdown",
            "topic_ids": {kb["id"]: [foreign_topic["id"]]},
        },
        {
            "kb_ids": [kb["id"]],
            "format": "clean_markdown",
            "topic_ids": {other_kb["id"]: [foreign_topic["id"]]},
        },
        {
            "kb_ids": [kb["id"]],
            "format": "json",
            "topic_ids": {kb["id"]: [root["id"]]},
        },
        {
            "kb_ids": [kb["id"]],
            "format": "markdown",
            "topic_ids": {kb["id"]: [root["id"]]},
        },
    ]
    for payload in invalid_payloads:
        response = client.post("/api/v1/exports", headers=headers, json=payload)
        assert response.status_code == 422, (payload, response.text)

    stranger = register_and_login(client, "note-scope-stranger")
    assert (
        client.post(
            "/api/v1/exports",
            headers=stranger,
            json={"kb_ids": [kb["id"]], "format": "clean_markdown"},
        ).status_code
        == 403
    )
    own = make_kb(client, stranger, "陌生人自己的库")
    assert (
        client.post(
            "/api/v1/exports",
            headers=stranger,
            json={
                "kb_ids": [own["id"]],
                "format": "clean_markdown",
                "topic_ids": {own["id"]: [root["id"]]},
            },
        ).status_code
        == 422
    )


def test_note_export_handles_no_topics_multi_library_and_json_compatibility(client):
    headers = register_and_login(client, "note-edge")
    uid = user_id_of(client, headers)
    no_topics = make_kb(client, headers, "无章节库")
    empty = make_kb(client, headers, "完全空库")
    second = make_kb(client, headers, "第二本笔记")
    point = seed_points(
        no_topics["id"],
        uid,
        [{"title": "无章节知识点", "content": "没有章节也能按未归类阅读"}],
    )[0]
    second_point = seed_points(
        second["id"],
        uid,
        [
            {
                "title": "第二本知识点",
                "content": "只应出现在第二本笔记中",
                "tags": ["第二本标签"],
            }
        ],
    )[0]

    with export_zip(
        client,
        headers,
        {
            "kb_ids": [no_topics["id"], empty["id"], second["id"]],
            "format": "clean_markdown",
        },
    ) as archive:
        assert set(archive.namelist()) == {
            "manifest.json",
            f"{no_topics['id']}/knowledge.md",
            f"{empty['id']}/knowledge.md",
            f"{second['id']}/knowledge.md",
        }
        no_topics_md = archive.read(f"{no_topics['id']}/knowledge.md").decode("utf-8")
        empty_md = archive.read(f"{empty['id']}/knowledge.md").decode("utf-8")
        second_md = archive.read(f"{second['id']}/knowledge.md").decode("utf-8")
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["kb_ids"] == [no_topics["id"], empty["id"], second["id"]]

    assert no_topics_md.startswith("# 无章节库\n")
    assert "## 未归类\n\n### 无章节知识点" in no_topics_md
    assert "没有章节也能按未归类阅读" in no_topics_md
    assert empty_md.strip() == "# 完全空库"
    assert second_md.startswith("# 第二本笔记\n")
    assert "只应出现在第二本笔记中" in second_md
    assert "第二本标签" not in second_md
    assert "无章节知识点" not in second_md
    assert "只应出现在第二本笔记中" not in no_topics_md
    for technical_id in (point["id"], second_point["id"], second["id"]):
        assert technical_id not in second_md

    # Full notes also handle no chapters/empty libraries and can scope one selected library while
    # another selected library remains whole-library without cross-contamination.
    with export_zip(
        client,
        headers,
        {
            "kb_ids": [no_topics["id"], second["id"]],
            "format": "full_notes",
            "include_wiki": True,
        },
    ) as archive:
        full_no_topics = archive.read(f"{no_topics['id']}/knowledge.md").decode("utf-8")
        full_second = archive.read(f"{second['id']}/knowledge.md").decode("utf-8")
    assert "无章节知识点" in full_no_topics and "## 未归类" in full_no_topics
    assert "第二本知识点" in full_second
    assert "无章节知识点" not in full_second and "第二本知识点" not in full_no_topics

    # Legacy JSON export remains byte-parseable and keeps its old top-level structure.
    response = client.post(
        "/api/v1/exports",
        headers=headers,
        json={"kb_ids": [no_topics["id"]], "format": "json"},
    )
    assert response.status_code == 200, response.text
    with ZipFile(io.BytesIO(response.content)) as archive:
        assert f"{no_topics['id']}/knowledge.json" in archive.namelist()
        data = json.loads(archive.read(f"{no_topics['id']}/knowledge.json"))
        assert data["schema_version"] == "knowflow.organization.v1"
        assert data["restorable_backup"] is False
        assert data["library"]["id"] == no_topics["id"]
        assert len(data["points"]) == 1
        assert "original_text" not in data["materials"][0]

def test_scoped_shared_material_omits_cross_range_original_summary_and_outputs(client):
    headers = register_and_login(client, "note-shared")
    uid = user_id_of(client, headers)
    kb = make_kb(client, headers, "共享资料库")
    other_headers = register_and_login(client, "note-shared-other")
    other_kb = make_kb(client, other_headers, "OTHER_USER_LIBRARY")
    seed_points(
        other_kb["id"],
        user_id_of(client, other_headers),
        [
            {
                "title": "OTHER_USER_TITLE",
                "content": "OTHER_USER_SECRET_BODY",
                "source_key": "other-secret",
                "source_title": "OTHER_USER_SOURCE",
                "original_text": "OTHER_USER_SECRET_ORIGINAL",
            }
        ],
    )
    selected = add_topic_at(client, headers, kb["id"], "SELECTED_A", position=0)
    unselected = add_topic_at(client, headers, kb["id"], "UNSELECTED_B", position=1)
    point_a, point_b, point_a_unique = seed_points(
        kb["id"],
        uid,
        [
            {
                "title": "POINT_A",
                "content": "BODY_A",
                "source_key": "shared",
                "source_title": "共享资料",
                "original_text": "ORIGINAL_A ORIGINAL_B_UNSELECTED",
                "summary": "SUMMARY_A SUMMARY_B_UNSELECTED",
                "source_url": "https://shared.example/SHARED_B_URL_UNSELECTED",
                "tags": ["A标签"],
            },
            {
                "title": "POINT_B_UNSELECTED_TITLE",
                "content": "BODY_B_UNSELECTED",
                "source_key": "shared",
            },
            {
                "title": "POINT_A_UNIQUE",
                "content": "BODY_A_UNIQUE",
                "source_key": "unique-a",
                "source_title": "A独有资料",
                "original_text": "ORIGINAL_A_UNIQUE",
                "summary": "SUMMARY_A_UNIQUE",
                "source_url": "https://example.com/a-unique",
            },
        ],
    )
    place_point(client, headers, kb["id"], point_a["id"], selected["id"])
    place_point(client, headers, kb["id"], point_b["id"], unselected["id"])
    place_point(client, headers, kb["id"], point_a_unique["id"], selected["id"])
    seed_summary(
        selected["id"],
        "SELECTED_A_SUMMARY",
        [
            {
                "point_id": point_a["id"],
                "title": "POINT_A_TITLE_SELECTED",
                "content_id": point_a["content_id"],
                "kb_id": kb["id"],
            },
            {
                "point_id": point_b["id"],
                "title": "POINT_B_UNSELECTED_TITLE",
                "content_id": point_b["content_id"],
                "kb_id": kb["id"],
            },
        ],
    )
    seed_summary(
        unselected["id"],
        "SUMMARY_B_BODY_UNSELECTED",
        [
            {
                "point_id": point_b["id"],
                "title": "POINT_B_UNSELECTED_TITLE",
                "content_id": point_b["content_id"],
                "kb_id": kb["id"],
            }
        ],
    )
    seed_wiki(
        uid,
        kb["id"],
        "A问答已选",
        "ANSWER_A_SELECTED",
        query_scope={
            "kb_ids": [kb["id"]],
            "topic_id": selected["id"],
            "include_descendants": True,
        },
        sources=[
            {
                "point_id": point_a["id"],
                "title": "POINT_A_TITLE_SELECTED",
                "content_id": point_a["content_id"],
                "kb_id": kb["id"],
            },
        ],
        suffix="selected-a",
    )
    seed_wiki(
        uid,
        kb["id"],
        "A问答越界过期",
        "WIKI_STALE_OUT_OF_SCOPE",
        query_scope={
            "kb_ids": [kb["id"]],
            "topic_id": selected["id"],
            "include_descendants": True,
        },
        sources=[
            {
                "point_id": point_b["id"],
                "title": "POINT_B_UNSELECTED_TITLE",
                "content_id": point_b["content_id"],
                "kb_id": kb["id"],
            },
            {
                "title": "BARE_B_UNSELECTED_TITLE",
                "kb_id": kb["id"],
            },
        ],
        suffix="selected-stale",
    )
    seed_wiki(
        uid,
        kb["id"],
        "B问答不应出现",
        "WIKI_B_UNSELECTED",
        query_scope={
            "kb_ids": [kb["id"]],
            "topic_id": unselected["id"],
            "include_descendants": True,
        },
        suffix="selected-b",
    )
    seed_wiki(
        uid,
        kb["id"],
        "全库问答不应出现",
        "WIKI_WHOLE_B_UNSELECTED",
        query_scope={},
        suffix="whole",
    )

    response = client.post(
        "/api/v1/exports",
        headers=headers,
        json={
            "kb_ids": [kb["id"]],
            "format": "full_notes",
            "topic_ids": {kb["id"]: [selected["id"]]},
            "include_original": True,
            "include_sources": True,
            "include_wiki": True,
            "include_summaries": True,
            "include_tags": True,
        },
    )
    assert response.status_code == 200, response.text
    with ZipFile(io.BytesIO(response.content)) as archive:
        assert set(archive.namelist()) == {
            "manifest.json",
            f"{kb['id']}/knowledge.md",
        }
        zip_text = "\n".join(
            archive.read(name).decode("utf-8") for name in archive.namelist()
        )
        md = archive.read(f"{kb['id']}/knowledge.md").decode("utf-8")
    for marker in (
        "ORIGINAL_B_UNSELECTED",
        "ORIGINAL_A ORIGINAL_B_UNSELECTED",
        "BODY_B_UNSELECTED",
        "POINT_B_UNSELECTED_TITLE",
        "SUMMARY_B_UNSELECTED",
        "SUMMARY_B_BODY_UNSELECTED",
        "WIKI_B_UNSELECTED",
        "WIKI_WHOLE_B_UNSELECTED",
        "WIKI_STALE_OUT_OF_SCOPE",
        "BARE_B_UNSELECTED_TITLE",
        "SHARED_B_URL_UNSELECTED",
        "OTHER_USER_SECRET_BODY",
        "OTHER_USER_SECRET_ORIGINAL",
    ):
        assert marker not in zip_text
    assert "## SELECTED_A" in md and "## UNSELECTED_B" not in md
    assert "POINT_A" in md and "BODY_A" in md
    assert "POINT_A_UNIQUE" in md and "BODY_A_UNIQUE" in md
    assert "ORIGINAL_A_UNIQUE" in md
    assert "SUMMARY_A_UNIQUE" in md and "https://example.com/a-unique" in md
    assert "SELECTED_A_SUMMARY" in md
    assert "POINT_A_TITLE_SELECTED" in md
    assert "ANSWER_A_SELECTED" in md and "A问答已选" in md
    assert "### 共享资料" in md
    assert "原文已省略" in md
    assert "无法按章节可靠拆分" in md
    assert "未选章节或未归类知识点" in md

    response = client.post(
        "/api/v1/exports",
        headers=headers,
        json={
            "kb_ids": [kb["id"]],
            "format": "full_notes",
            "topic_ids": {kb["id"]: [selected["id"]]},
            "include_sources": True,
        },
    )
    assert response.status_code == 200, response.text
    with ZipFile(io.BytesIO(response.content)) as archive:
        source_only_md = archive.read(f"{kb['id']}/knowledge.md").decode("utf-8")
    assert "POINT_A" in source_only_md and "BODY_A" in source_only_md
    assert "SUMMARY_B_UNSELECTED" not in source_only_md
    assert "SHARED_B_URL_UNSELECTED" not in source_only_md
    assert "SUMMARY_A_UNIQUE" in source_only_md
    assert "https://example.com/a-unique" in source_only_md
    assert "已省略" in source_only_md
    assert "无法按章节可靠拆分" in source_only_md
    assert (
        client.post(
            "/api/v1/exports",
            headers=other_headers,
            json={
                "kb_ids": [kb["id"]],
                "format": "full_notes",
                "topic_ids": {kb["id"]: [selected["id"]]},
                "include_original": True,
            },
        ).status_code
        == 403
    )


def test_scoped_shared_material_rules_for_children_unclassified_full_selection_and_legacy(client):
    headers = register_and_login(client, "note-shared-tree")
    uid = user_id_of(client, headers)
    kb = make_kb(client, headers, "章节共享资料库")
    root_a = add_topic_at(client, headers, kb["id"], "ROOT_A", position=0)
    child_a = add_topic_at(
        client,
        headers,
        kb["id"],
        "CHILD_A",
        parent_id=root_a["id"],
        position=0,
    )
    root_b = add_topic_at(client, headers, kb["id"], "ROOT_B", position=1)
    (
        point_a,
        point_child,
        point_b,
        point_unclassified,
        point_unique,
        point_a_shared_unclassified,
    ) = seed_points(
        kb["id"],
        uid,
        [
            {
                "title": "POINT_A",
                "content": "BODY_A",
                "source_key": "shared-ab",
                "source_title": "A/B共享资料",
                "original_text": "ORIGINAL_AB_SHARED",
            },
            {
                "title": "POINT_CHILD_A",
                "content": "BODY_CHILD_A",
                "source_key": "shared-parent-child",
                "source_title": "父子共享资料",
                "original_text": "ORIGINAL_PARENT_CHILD_SHARED",
            },
            {
                "title": "POINT_B",
                "content": "BODY_B_UNSELECTED",
                "source_key": "shared-ab",
            },
            {
                "title": "POINT_UNCLASSIFIED",
                "content": "BODY_UNCLASSIFIED_UNSELECTED",
                "source_key": "shared-selected-unclassified",
                "source_title": "已选与未归类共享资料",
                "original_text": "ORIGINAL_SELECTED_UNCLASSIFIED_SHARED",
            },
            {
                "title": "POINT_UNIQUE",
                "content": "BODY_UNIQUE",
                "source_key": "unique",
                "source_title": "独有资料",
                "original_text": "ORIGINAL_UNIQUE",
            },
            {
                "title": "POINT_A_SHARED_WITH_UNCLASSIFIED",
                "content": "BODY_A_SHARED_WITH_UNCLASSIFIED",
                "source_key": "shared-selected-unclassified",
            },
        ],
    )
    # POINT_CHILD_A shares its material with a point in the unselected parent A.
    parent_point = seed_points(
        kb["id"],
        uid,
        [
            {
                "title": "POINT_PARENT_SHARES_CHILD_MATERIAL",
                "content": "BODY_PARENT_SHARED_WITH_CHILD",
                "source_key": "tmp-never-used",
            }
        ],
    )[0]
    # Merge by pointing parent point at the child's material instead of creating a new source:
    async def attach_parent_point_to_child_material():
        async with async_session_factory() as db:
            child_content = await db.get(ContentItem, point_child["content_id"])
            parent = await db.get(KnowledgePoint, parent_point["id"])
            parent.content_id = child_content.id
            await db.commit()

    asyncio.run(attach_parent_point_to_child_material())
    place_point(client, headers, kb["id"], point_a["id"], root_a["id"])
    place_point(client, headers, kb["id"], point_child["id"], child_a["id"])
    place_point(client, headers, kb["id"], parent_point["id"], root_a["id"])
    place_point(client, headers, kb["id"], point_b["id"], root_b["id"])
    place_point(client, headers, kb["id"], point_unique["id"], child_a["id"])
    place_point(
        client,
        headers,
        kb["id"],
        point_a_shared_unclassified["id"],
        child_a["id"],
    )
    seed_summary(
        child_a["id"],
        "CHILD_SUMMARY_SELECTED",
        [
            {
                "point_id": point_child["id"],
                "title": "POINT_CHILD_A_TITLE",
                "content_id": point_child["content_id"],
                "kb_id": kb["id"],
            },
            {
                "point_id": point_b["id"],
                "title": "POINT_B_TITLE_UNSELECTED",
                "content_id": point_b["content_id"],
                "kb_id": kb["id"],
            },
        ],
    )
    seed_wiki(
        uid,
        kb["id"],
        "CHILD_WIKI",
        "ANSWER_CHILD_SELECTED",
        query_scope={
            "kb_ids": [kb["id"]],
            "topic_id": child_a["id"],
            "include_descendants": True,
        },
        sources=[
            {
                "point_id": point_child["id"],
                "title": "POINT_CHILD_A_TITLE",
                "content_id": point_child["content_id"],
                "kb_id": kb["id"],
            }
        ],
        suffix="child",
    )
    seed_wiki(
        uid,
        kb["id"],
        "CHILD_STALE_WIKI",
        "ANSWER_CHILD_STALE_SHOULD_NOT_EXPORT",
        query_scope={
            "kb_ids": [kb["id"]],
            "topic_id": child_a["id"],
            "include_descendants": True,
        },
        sources=[
            {
                "title": "UNSCOPED_SOURCE_TITLE_SHOULD_NOT_INFER",
                "kb_id": kb["id"],
            }
        ],
        suffix="child-stale",
    )

    def export(payload):
        response = client.post("/api/v1/exports", headers=headers, json=payload)
        assert response.status_code == 200, response.text
        with ZipFile(io.BytesIO(response.content)) as archive:
            return archive.read(f"{kb['id']}/knowledge.md").decode("utf-8")

    # Selecting parent A includes child A. B and unclassified points stay out.
    parent_md = export(
        {
            "kb_ids": [kb["id"]],
            "format": "full_notes",
            "topic_ids": {kb["id"]: [root_a["id"]]},
            "include_original": True,
            "include_sources": True,
            "include_wiki": True,
        }
    )
    assert "BODY_A" in parent_md and "BODY_CHILD_A" in parent_md
    assert "BODY_A_SHARED_WITH_UNCLASSIFIED" in parent_md
    assert "ORIGINAL_AB_SHARED" not in parent_md
    assert "ORIGINAL_SELECTED_UNCLASSIFIED_SHARED" not in parent_md
    assert "ORIGINAL_PARENT_CHILD_SHARED" in parent_md
    assert "ORIGINAL_UNIQUE" in parent_md
    assert "BODY_B_UNSELECTED" not in parent_md
    assert "BODY_UNCLASSIFIED_UNSELECTED" not in parent_md
    assert "CHILD_SUMMARY_SELECTED" in parent_md
    assert "POINT_B_TITLE_UNSELECTED" not in parent_md
    assert "ANSWER_CHILD_SELECTED" in parent_md
    assert "ANSWER_CHILD_STALE_SHOULD_NOT_EXPORT" not in parent_md
    assert "UNSCOPED_SOURCE_TITLE_SHOULD_NOT_INFER" not in parent_md
    assert "原文已省略" in parent_md

    # Selecting only child A makes the parent-point-shared material cross-range too.
    child_md = export(
        {
            "kb_ids": [kb["id"]],
            "format": "clean_markdown",
            "topic_ids": {kb["id"]: [child_a["id"]]},
        }
    )
    assert "BODY_CHILD_A" in child_md and "BODY_UNIQUE" in child_md
    assert "BODY_A_SHARED_WITH_UNCLASSIFIED" in child_md
    assert "\nBODY_A\n" not in child_md
    assert "BODY_PARENT_SHARED_WITH_CHILD" not in child_md
    assert "ORIGINAL_" not in child_md
    child_full_md = export(
        {
            "kb_ids": [kb["id"]],
            "format": "full_notes",
            "topic_ids": {kb["id"]: [child_a["id"]]},
            "include_original": True,
            "include_sources": True,
        }
    )
    assert "ORIGINAL_PARENT_CHILD_SHARED" not in child_full_md
    assert "ORIGINAL_SELECTED_UNCLASSIFIED_SHARED" not in child_full_md
    assert "ORIGINAL_UNIQUE" in child_full_md
    assert "原文已省略" in child_full_md

    # Selecting A + B makes A/B shared material safe, but unclassified still stays out.
    both_md = export(
        {
            "kb_ids": [kb["id"]],
            "format": "full_notes",
            "topic_ids": {kb["id"]: [root_a["id"], root_b["id"]]},
            "include_original": True,
            "include_sources": True,
        }
    )
    assert "ORIGINAL_AB_SHARED" in both_md
    assert "ORIGINAL_PARENT_CHILD_SHARED" in both_md
    assert "ORIGINAL_UNIQUE" in both_md
    assert "BODY_A_SHARED_WITH_UNCLASSIFIED" in both_md
    assert "ORIGINAL_SELECTED_UNCLASSIFIED_SHARED" not in both_md
    assert "BODY_B_UNSELECTED" in both_md
    assert "BODY_UNCLASSIFIED_UNSELECTED" not in both_md
    assert "原文已省略" in both_md

    # Whole library includes every point and original without omission notices.
    whole_md = export(
        {
            "kb_ids": [kb["id"]],
            "format": "full_notes",
            "include_original": True,
            "include_sources": True,
        }
    )
    for marker in (
        "ORIGINAL_AB_SHARED",
        "ORIGINAL_PARENT_CHILD_SHARED",
        "ORIGINAL_SELECTED_UNCLASSIFIED_SHARED",
        "ORIGINAL_UNIQUE",
        "BODY_B_UNSELECTED",
        "BODY_UNCLASSIFIED_UNSELECTED",
    ):
        assert marker in whole_md
    assert "无法按章节可靠拆分" not in whole_md

    # Legacy JSON and legacy Markdown keep their original full-library behavior.
    response = client.post(
        "/api/v1/exports",
        headers=headers,
        json={"kb_ids": [kb["id"]], "format": "json", "include_original": True},
    )
    assert response.status_code == 200, response.text
    with ZipFile(io.BytesIO(response.content)) as archive:
        data = json.loads(archive.read(f"{kb['id']}/knowledge.json"))
        originals = {item["original_text"] for item in data["materials"]}
        assert "ORIGINAL_AB_SHARED" in originals
        assert "ORIGINAL_SELECTED_UNCLASSIFIED_SHARED" in originals
    response = client.post(
        "/api/v1/exports",
        headers=headers,
        json={"kb_ids": [kb["id"]], "format": "markdown", "include_original": True},
    )
    assert response.status_code == 200, response.text
    with ZipFile(io.BytesIO(response.content)) as archive:
        legacy_md = archive.read(f"{kb['id']}/knowledge.md").decode("utf-8")
    assert "ORIGINAL_AB_SHARED" in legacy_md
    assert "ORIGINAL_SELECTED_UNCLASSIFIED_SHARED" in legacy_md
    assert "无法按章节可靠拆分" not in legacy_md
