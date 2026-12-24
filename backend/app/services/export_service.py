"""Knowledge export with explicit fields; credentials and account settings are excluded."""

import json
from tempfile import SpooledTemporaryFile
from zipfile import ZipFile, ZIP_DEFLATED

from sqlalchemy import select
from app.core.exceptions import ValidationError
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from app.models.knowledge_base import KnowledgeBase
from app.models.organization import (
    TopicNode,
    TopicPointLink,
    KnowledgeTag,
    TagAlias,
    PointTag,
    TopicSummary,
)
from app.models.merge_history import MergeHistory
from app.models.wiki_entry import WikiEntry
from app.services.knowledge_base_service import KnowledgeBaseService
from app.services.topic_service import TopicService


def fields(entity, names):
    return {name: getattr(entity, name) for name in names.split()}


class ExportService:
    def __init__(self, db):
        self.db = db

    async def library(self, user_id, kb_id, options):
        kb = await KnowledgeBaseService(self.db).get_kb(user_id, kb_id)
        materials = list(
            await self.db.scalars(
                select(ContentItem)
                .where(ContentItem.kb_id == kb_id)
                .order_by(ContentItem.id)
            )
        )
        if not options.include_history:
            materials = [item for item in materials if item.merge_status == "active"]
        material_ids = {item.id for item in materials}
        points = list(
            await self.db.scalars(
                select(KnowledgePoint)
                .where(KnowledgePoint.content_id.in_(material_ids))
                .order_by(KnowledgePoint.id)
            )
        )
        if not options.include_history:
            points = [point for point in points if not point.archived]
        point_ids = [point.id for point in points]
        nodes = await TopicService(self.db).nodes(user_id, kb_id)
        node_ids = [node.id for node in nodes]
        links = list(
            await self.db.scalars(
                select(TopicPointLink)
                .join(TopicNode, TopicPointLink.topic_id == TopicNode.id)
                .join(KnowledgeBase, TopicNode.kb_id == KnowledgeBase.id)
                .where(
                    KnowledgeBase.user_id == user_id,
                    TopicPointLink.point_id.in_(point_ids),
                )
            )
        )
        linked_points = list(
            await self.db.scalars(
                select(KnowledgePoint)
                .join(ContentItem, KnowledgePoint.content_id == ContentItem.id)
                .join(KnowledgeBase, KnowledgePoint.kb_id == KnowledgeBase.id)
                .where(
                    KnowledgePoint.id.in_(
                        select(TopicPointLink.point_id).where(
                            TopicPointLink.topic_id.in_(node_ids),
                            TopicPointLink.status == "confirmed",
                        )
                    ),
                    KnowledgePoint.archived.is_(False),
                    ContentItem.merge_status == "active",
                    KnowledgeBase.user_id == user_id,
                )
            )
        )
        known = set(point_ids)
        foreign_points = [point for point in linked_points if point.id not in known]
        foreign_materials = list(
            await self.db.scalars(
                select(ContentItem).where(
                    ContentItem.id.in_([point.content_id for point in foreign_points])
                )
            )
        )
        cross_links = list(
            await self.db.scalars(
                select(TopicPointLink).where(
                    TopicPointLink.topic_id.in_(node_ids),
                    TopicPointLink.point_id.in_([point.id for point in foreign_points]),
                )
            )
        )
        cross_nodes = list(
            await self.db.scalars(
                select(TopicNode).where(
                    TopicNode.id.in_([link.topic_id for link in links]),
                    TopicNode.kb_id != kb_id,
                )
            )
        )
        point_tags = list(
            await self.db.scalars(
                select(PointTag).where(PointTag.point_id.in_(point_ids))
            )
        )
        tags = list(
            await self.db.scalars(
                select(KnowledgeTag).where(
                    KnowledgeTag.user_id == user_id,
                    KnowledgeTag.id.in_([link.tag_id for link in point_tags]),
                )
            )
        )
        aliases = list(
            await self.db.scalars(
                select(TagAlias).where(
                    TagAlias.user_id == user_id,
                    TagAlias.tag_id.in_([tag.id for tag in tags]),
                )
            )
        )
        summaries, seen = [], set()
        for summary in await self.db.scalars(
            select(TopicSummary)
            .where(TopicSummary.topic_id.in_(node_ids))
            .order_by(TopicSummary.version.desc())
        ):
            if options.include_history or summary.topic_id not in seen:
                summaries.append(
                    {
                        "id": summary.id,
                        "topic_id": summary.topic_id,
                        **await TopicService(self.db).summary_out(user_id, summary),
                    }
                )
            seen.add(summary.topic_id)
        from app.services.wiki_service import WikiService
        raw_wiki = list(
            await self.db.scalars(
                select(WikiEntry).where(
                    WikiEntry.user_id == user_id, WikiEntry.kb_id == kb_id
                )
            )
        )
        wiki_service = WikiService(self.db)
        wiki = []
        for entry in raw_wiki:
            if await wiki_service.is_entry_valid(entry, require_sources=False):
                wiki.append(entry)
            else:
                # Never export a stale answer; keep only the safe question/count shell.
                wiki.append(wiki_service.masked_entry(entry))
        history = (
            list(
                await self.db.scalars(
                    select(MergeHistory).where(MergeHistory.kb_id == kb_id)
                )
            )
            if options.include_history
            else []
        )
        return {
            "schema_version": "knowflow.organization.v1",
            "restorable_backup": False,
            "library": fields(
                kb,
                "id name description tags folder_id version tree_version created_at updated_at",
            ),
            "topics": [
                fields(
                    node,
                    "id kb_id parent_id name description position origin protected",
                )
                for node in nodes
            ],
            "materials": [
                fields(
                    item,
                    "id kb_id title source_type source_url distilled_text summary extracted_knowledge collection_topic_id merge_status merged_into_id created_at updated_at"
                    + (" original_text" if options.include_original else ""),
                )
                for item in materials
            ],
            "points": [
                {
                    **fields(
                        point,
                        "id kb_id content_id title content importance category archived manual_edited version extraction_source",
                    ),
                    "tags": point.tags,
                }
                for point in points
            ],
            "placements": [
                fields(
                    link,
                    "id point_id topic_id is_primary origin status confidence reason",
                )
                for link in links
            ],
            "linked_knowledge": {
                "points": [
                    {
                        **fields(point, "id kb_id content_id title content"),
                        "tags": point.tags,
                    }
                    for point in foreign_points
                ],
                "materials": [
                    fields(item, "id kb_id title source_url")
                    for item in foreign_materials
                ],
                "placements": [
                    fields(link, "id point_id topic_id is_primary origin status")
                    for link in cross_links
                ],
                "target_topics": [
                    fields(node, "id kb_id name") for node in cross_nodes
                ],
            },
            "tags": [fields(tag, "id name normalized_name") for tag in tags],
            "tag_aliases": [
                fields(alias, "id tag_id normalized_name") for alias in aliases
            ],
            "point_tags": [fields(link, "id point_id tag_id") for link in point_tags],
            "summaries": summaries,
            "wiki": [
                fields(
                    entry,
                    "id kb_id question answer sources query_scope ask_count is_published created_at updated_at",
                )
                for entry in wiki
            ],
            "merge_history": [
                fields(
                    item,
                    "id target_id source_ids source_titles merged_result_id strategy summary conflicts created_at",
                )
                for item in history
            ],
        }

    @staticmethod
    def _heading_text(value, fallback="未命名"):
        text = str(value or "").replace("\r\n", "\n").replace("\r", "\n")
        lines = [part.strip() for part in text.split("\n") if part.strip()]
        return " ".join(lines) or fallback

    @staticmethod
    def _body_text(value):
        return str(value or "").replace("\r\n", "\n").replace("\r", "\n").strip()

    @staticmethod
    def _source_titles(
        sources,
        point_by_id,
        exported_point_ids,
        kb_id=None,
        require_point_id=False,
    ):
        titles = []
        if not isinstance(sources, list):
            return titles
        for source in sources:
            if not isinstance(source, dict):
                continue
            point_id = source.get("point_id")
            if point_id is None:
                if require_point_id:
                    continue
            elif exported_point_ids is not None:
                if str(point_id) not in exported_point_ids:
                    continue
            source_kb = source.get("kb_id")
            if (
                kb_id
                and source_kb is not None
                and str(source_kb) != str(kb_id)
            ):
                point = (
                    point_by_id.get(str(point_id))
                    if point_id is not None
                    else None
                )
                if not point or str(point.get("kb_id")) != str(kb_id):
                    continue
            title = source.get("title") or source.get("content_title")
            if not title and point_id is not None:
                point = point_by_id.get(str(point_id))
                title = point.get("title") if point else None
            if title:
                clean = ExportService._heading_text(title, fallback="")
                if clean and clean not in titles:
                    titles.append(clean)
        return titles

    @staticmethod
    def _resolve_topic_scope(data, requested_ids):
        node_by_id = {str(node["id"]): node for node in data["topics"]}
        if requested_ids is None:
            return set(node_by_id), False
        requested = [str(item) for item in requested_ids]
        if not requested:
            raise ValidationError("所选章节范围不能为空，不能回退为整库")
        missing = [item for item in requested if item not in node_by_id]
        if missing:
            raise ValidationError("所选章节不存在或不属于该知识库")
        selected = set(requested)
        changed = True
        while changed:
            changed = False
            for node_id, node in node_by_id.items():
                parent_id = node.get("parent_id")
                if (
                    node_id not in selected
                    and parent_id is not None
                    and str(parent_id) in selected
                ):
                    selected.add(node_id)
                    changed = True
        return selected, True

    @staticmethod
    def _wiki_in_scope(entry, kb_id, selected_topic_ids, scoped):
        if str(entry.get("kb_id") or "") != str(kb_id):
            return False
        if not scoped:
            return True
        scope = entry.get("query_scope")
        if not isinstance(scope, dict):
            return False
        topic_id = scope.get("topic_id")
        if not topic_id or str(topic_id) not in selected_topic_ids:
            return False
        kb_ids = scope.get("kb_ids")
        if kb_ids and {str(item) for item in kb_ids} != {str(kb_id)}:
            return False
        if scope.get("folder_id") or scope.get("content_ids"):
            return False
        return True

    def note_markdown(self, data, options, requested_topic_ids=None):
        """Readable Markdown notes scoped to one library and the requested chapters."""
        library = data["library"]
        kb_id = str(library["id"])
        full = options.format == "full_notes"
        selected, scoped = self._resolve_topic_scope(data, requested_topic_ids)
        node_by_id = {str(node["id"]): node for node in data["topics"]}
        point_by_id = {str(point["id"]): point for point in data["points"]}
        material_by_id = {str(item["id"]): item for item in data["materials"]}
        exported_material_ids: set[str] = set()

        def point_key(point):
            importance = float(point.get("importance") or 0)
            return (
                -importance,
                str(point.get("title") or "").casefold(),
                str(point.get("id")),
            )

        confirmed_links = [
            link
            for link in data["placements"]
            if link.get("status") == "confirmed"
            and str(link.get("topic_id")) in node_by_id
            and str(link.get("point_id")) in point_by_id
        ]
        all_placed_ids = {str(link["point_id"]) for link in confirmed_links}
        links_by_topic: dict[str, list[str]] = {}
        for link in confirmed_links:
            links_by_topic.setdefault(str(link["topic_id"]), []).append(str(link["point_id"]))
        for topic_id in links_by_topic:
            links_by_topic[topic_id] = sorted(
                set(links_by_topic[topic_id]),
                key=lambda point_id: point_key(point_by_id[point_id]),
            )
        if scoped:
            scoped_point_ids = {
                point_id
                for topic_id, point_ids in links_by_topic.items()
                if topic_id in selected
                for point_id in point_ids
            }
        else:
            scoped_point_ids = set(point_by_id)
        points_by_content: dict[str, list[str]] = {}
        for point_id, point in point_by_id.items():
            points_by_content.setdefault(str(point.get("content_id")), []).append(
                point_id
            )
        shared_material_ids: set[str] = set()
        if scoped:
            for item in data["materials"]:
                material_id = str(item["id"])
                collection_topic = item.get("collection_topic_id")
                collection_out_of_scope = (
                    collection_topic is not None
                    and str(collection_topic) not in selected
                )
                points_out_of_scope = any(
                    point_id not in scoped_point_ids
                    for point_id in points_by_content.get(material_id, [])
                )
                if collection_out_of_scope or points_out_of_scope:
                    shared_material_ids.add(material_id)

        summaries_by_topic = {}
        for summary in data.get("summaries", []):
            topic_id = str(summary.get("topic_id"))
            if topic_id not in summaries_by_topic:
                summaries_by_topic[topic_id] = summary

        blocks: list[str] = [f"# {self._heading_text(library.get('name'), fallback='知识库')}"]
        if full:
            description = self._body_text(library.get("description"))
            if description:
                blocks.append(description)
            if options.include_tags and library.get("tags"):
                blocks.append("**标签**：" + "、".join(str(tag) for tag in library["tags"]))

        def append_point(point, chapter_depth):
            exported_material_ids.add(str(point.get("content_id")))
            if chapter_depth is None:
                level = 3
            else:
                level = min(chapter_depth + 3, 6)
            title = self._heading_text(point.get("title"), fallback="未命名知识点")
            blocks.append(f"{'#' * level} {title}")
            content = self._body_text(point.get("content"))
            if content:
                blocks.append(content)
            if full and options.include_tags and point.get("tags"):
                blocks.append(
                    "**标签**："
                    + "、".join(sorted(str(tag) for tag in point["tags"]))
                )
            if full and options.include_sources:
                material = material_by_id.get(str(point.get("content_id")))
                if material and material.get("title"):
                    blocks.append(
                        "**来源**：" + self._heading_text(material["title"], fallback="未命名资料")
                    )

        children: dict[str | None, list[dict]] = {}
        for node in data["topics"]:
            parent = str(node["parent_id"]) if node.get("parent_id") is not None else None
            children.setdefault(parent, []).append(node)
        roots = [
            node
            for node in data["topics"]
            if str(node["id"]) in selected
            and (
                node.get("parent_id") is None
                or str(node.get("parent_id")) not in selected
            )
        ]

        def append_topic(node, depth):
            node_id = str(node["id"])
            blocks.append(
                f"{'#' * min(2 + depth, 6)} {self._heading_text(node.get('name'), fallback='未命名章节')}"
            )
            if full:
                description = self._body_text(node.get("description"))
                if description:
                    blocks.append(description)
                if options.include_summaries:
                    summary = summaries_by_topic.get(node_id)
                    if summary and not summary.get("unavailable"):
                        body = self._body_text(summary.get("body"))
                        if body:
                            blocks.append("**摘要**")
                            blocks.append(body)
                        citations = self._source_titles(
                            summary.get("sources"),
                            point_by_id,
                            scoped_point_ids,
                            kb_id=kb_id,
                            require_point_id=scoped,
                        )
                        if citations:
                            blocks.append("**引用**：" + "、".join(citations))
            for point_id in links_by_topic.get(node_id, []):
                append_point(point_by_id[point_id], depth)
            for child in children.get(node_id, []):
                if str(child["id"]) in selected:
                    append_topic(child, depth + 1)

        for root in roots:
            append_topic(root, 0)

        if not scoped:
            unclassified = sorted(
                (
                    point
                    for point in data["points"]
                    if str(point["id"]) not in all_placed_ids
                ),
                key=point_key,
            )
            if unclassified:
                blocks.append("## 未归类")
                for point in unclassified:
                    append_point(point, 0)

        if full and options.include_wiki:
            wiki_entries = [
                entry
                for entry in data.get("wiki", [])
                if entry.get("is_published")
                and self._body_text(entry.get("answer"))
                and self._wiki_in_scope(entry, kb_id, selected, scoped)
            ]
            wiki_entries.sort(
                key=lambda entry: (
                    str(entry.get("question") or "").casefold(),
                    str(entry.get("id")),
                )
            )
            if wiki_entries:
                blocks.append("## 精选问答")
                for entry in wiki_entries:
                    blocks.append(
                        f"### {self._heading_text(entry.get('question'), fallback='未命名问答')}"
                    )
                    blocks.append(self._body_text(entry.get("answer")))
                    citations = self._source_titles(
                        entry.get("sources"),
                        point_by_id,
                        scoped_point_ids,
                        kb_id=kb_id,
                        require_point_id=scoped,
                    )
                    if citations:
                        blocks.append("**引用**：" + "、".join(citations))

        if full and (options.include_sources or options.include_original):
            if scoped:
                materials = [
                    item
                    for item in data["materials"]
                    if str(item["id"]) in exported_material_ids
                    or (
                        item.get("collection_topic_id") is not None
                        and str(item.get("collection_topic_id")) in selected
                    )
                ]
            else:
                materials = list(data["materials"])
            materials.sort(
                key=lambda item: (
                    str(item.get("title") or "").casefold(),
                    str(item.get("id")),
                )
            )
            if materials:
                blocks.append("## 来源资料")
                for item in materials:
                    material_id = str(item["id"])
                    shared_material = scoped and material_id in shared_material_ids
                    blocks.append(
                        f"### {self._heading_text(item.get('title'), fallback='未命名资料')}"
                    )
                    if shared_material:
                        omitted = []
                        source_url = str(item.get("source_url") or "").strip()
                        summary = self._body_text(item.get("summary"))
                        original = self._body_text(item.get("original_text"))
                        if options.include_sources:
                            if source_url:
                                omitted.append("来源链接")
                            if summary:
                                omitted.append("资料摘要")
                        if options.include_original and original:
                            omitted.append("整篇原文")
                        if omitted:
                            label = (
                                "**原文已省略**"
                                if "整篇原文" in omitted
                                else "**来源资料内容已省略**"
                            )
                            blocks.append(label)
                            blocks.append(
                                "该资料同时关联未选章节或未归类知识点，无法按章节可靠拆分，已省略"
                                + "、".join(omitted)
                                + "。"
                            )
                        continue
                    if options.include_sources:
                        source_url = str(item.get("source_url") or "").strip()
                        if source_url:
                            blocks.append(f"**链接**：{source_url}")
                        summary = self._body_text(item.get("summary"))
                        if summary:
                            blocks.append("**资料摘要**")
                            blocks.append(summary)
                    if options.include_original:
                        original = self._body_text(item.get("original_text"))
                        if original:
                            blocks.append("#### 原文")
                            blocks.append(original)

        return "\n\n".join(block for block in blocks if block) + "\n"

    @staticmethod
    def markdown(data):
        lines = [f"# {data['library']['name']}", "知识内容导出，不支持直接恢复。"]
        related = data["linked_knowledge"]
        materials = {
            item["id"]: item for item in [*data["materials"], *related["materials"]]
        }
        points = {point["id"]: point for point in [*data["points"], *related["points"]]}
        placed = set()

        def point_text(point):
            source = materials[point["content_id"]]
            lines.extend(
                [
                    f"### {point['title']}",
                    point["content"],
                    f"标签：{'、'.join(point['tags'])}",
                    f"来源：[{source['title']}](#material-{source['id']}) · 库 {point['kb_id']} · 知识点 {point['id']}",
                ]
            )

        def branch(parent=None, depth=0):
            for node in (
                node for node in data["topics"] if node["parent_id"] == parent
            ):
                lines.extend(
                    [f"{'#' * min(2 + depth, 6)} {node['name']}", node["description"]]
                )
                for summary in data["summaries"]:
                    if summary["topic_id"] == node["id"]:
                        lines.extend(
                            [
                                f"综述 v{summary['version']}",
                                summary["body"],
                                json.dumps(
                                    summary["sources"], ensure_ascii=False, default=str
                                ),
                            ]
                        )
                for link in [*data["placements"], *related["placements"]]:
                    if link["topic_id"] == node["id"] and link["status"] == "confirmed":
                        point_text(points[link["point_id"]])
                        placed.add(link["point_id"])
                branch(node["id"], depth + 1)

        branch()
        lines.append("## 未归类")
        for point in data["points"]:
            if point["id"] not in placed:
                point_text(point)
        lines.append("## 库外关联")
        for node in related["target_topics"]:
            linked = [
                str(link["point_id"])
                for link in data["placements"]
                if link["topic_id"] == node["id"]
            ]
            lines.append(
                f"来源知识点 {', '.join(linked)} → 库 {node['kb_id']} / {node['name']}"
            )
        lines.append("## 关联来源")
        for item in related["materials"]:
            lines.extend(
                [
                    f'<a id="material-{item["id"]}"></a>',
                    f"{item['title']} · 库 {item['kb_id']} · 材料 {item['id']}",
                    item["source_url"] or "",
                ]
            )
        lines.append("## 来源材料")
        for item in data["materials"]:
            lines.extend(
                [
                    f'<a id="material-{item["id"]}"></a>',
                    f"### {item['title']}",
                    f"材料 ID：{item['id']} · 收藏章节：{item['collection_topic_id'] or '未归类'}",
                    item["source_url"] or "",
                    item["summary"] or "",
                    item["distilled_text"] or "",
                ]
            )
            if "original_text" in item:
                lines.extend(["#### 原文", item["original_text"]])
        lines.append("## Wiki")
        for entry in data["wiki"]:
            lines.extend(
                [
                    f"### {entry['question']}",
                    entry["answer"] or "待更新",
                    json.dumps(entry["sources"], ensure_ascii=False, default=str),
                ]
            )
        return "\n\n".join(lines)

    async def archive(self, user_id, options):
        kb_ids = list(dict.fromkeys(options.kb_ids))
        folder_ids = set()
        for kb_id in kb_ids:
            kb = await KnowledgeBaseService(self.db).get_kb(user_id, kb_id)
            if kb.folder_id:
                folder_ids.add(kb.folder_id)
        from app.models.folder import Folder

        folders = list(
            await self.db.scalars(
                select(Folder).where(
                    Folder.user_id == user_id, Folder.id.in_(folder_ids)
                )
            )
        )
        note_formats = {"clean_markdown", "full_notes"}
        manifest_options = options.model_dump()
        if options.format not in note_formats:
            manifest_options = {
                key: manifest_options[key]
                for key in ("format", "include_original", "include_history")
            }
        elif options.format == "clean_markdown":
            manifest_options.update(
                include_original=False,
                include_history=False,
                include_summaries=False,
                include_wiki=False,
                include_sources=False,
                include_tags=False,
            )
        elif options.format == "full_notes":
            manifest_options["include_history"] = False
        output = SpooledTemporaryFile(max_size=4 * 1024 * 1024, mode="w+b")
        try:
            with ZipFile(output, "w", ZIP_DEFLATED) as archive:
                archive.writestr(
                    "manifest.json",
                    json.dumps(
                        {
                            "schema_version": "knowflow.organization.v1",
                            "restorable_backup": False,
                            **manifest_options,
                            "kb_ids": kb_ids,
                            "folders": [
                                fields(folder, "id name position auto_classify version")
                                for folder in folders
                            ],
                        },
                        default=str,
                        ensure_ascii=False,
                    ),
                )
                for kb_id in kb_ids:
                    requested_topics = (
                        options.topic_ids.get(kb_id)
                        if options.topic_ids is not None
                        else None
                    )
                    if options.format in note_formats:
                        library_options = options.model_copy(
                            update={
                                "include_history": False,
                                "include_original": (
                                    options.include_original
                                    if options.format == "full_notes"
                                    else False
                                ),
                            }
                        )
                    else:
                        library_options = options
                    data = await self.library(user_id, kb_id, library_options)
                    if options.format in ("json", "markdown"):
                        archive.writestr(
                            f"{kb_id}/knowledge.json",
                            json.dumps(data, ensure_ascii=False, default=str, indent=2),
                        )
                    if options.format == "markdown":
                        archive.writestr(f"{kb_id}/knowledge.md", self.markdown(data))
                    elif options.format in note_formats:
                        archive.writestr(
                            f"{kb_id}/knowledge.md",
                            self.note_markdown(data, options, requested_topics),
                        )
            output.seek(0)
            return output
        except Exception:
            output.close()
            raise
