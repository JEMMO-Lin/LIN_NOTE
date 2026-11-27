"""Knowledge export with explicit fields; credentials and account settings are excluded."""
import json
from tempfile import SpooledTemporaryFile
from zipfile import ZipFile, ZIP_DEFLATED

from sqlalchemy import select
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from app.models.organization import TopicNode, TopicPointLink, KnowledgeTag, TagAlias, PointTag, TopicSummary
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
        materials = list(await self.db.scalars(select(ContentItem).where(ContentItem.kb_id == kb_id).order_by(ContentItem.id)))
        if not options.include_history:
            materials = [item for item in materials if item.merge_status == "active"]
        material_ids = {item.id for item in materials}
        points = list(await self.db.scalars(select(KnowledgePoint).where(KnowledgePoint.content_id.in_(material_ids)).order_by(KnowledgePoint.id)))
        if not options.include_history:
            points = [point for point in points if not point.archived]
        point_ids = [point.id for point in points]
        nodes = await TopicService(self.db).nodes(user_id, kb_id)
        node_ids = [node.id for node in nodes]
        links = list(await self.db.scalars(select(TopicPointLink).where(TopicPointLink.topic_id.in_(node_ids), TopicPointLink.point_id.in_(point_ids))))
        point_tags = list(await self.db.scalars(select(PointTag).where(PointTag.point_id.in_(point_ids))))
        tags = list(await self.db.scalars(select(KnowledgeTag).where(KnowledgeTag.user_id == user_id, KnowledgeTag.id.in_([link.tag_id for link in point_tags]))))
        aliases = list(await self.db.scalars(select(TagAlias).where(TagAlias.user_id == user_id, TagAlias.tag_id.in_([tag.id for tag in tags]))))
        summaries, seen = [], set()
        for summary in await self.db.scalars(select(TopicSummary).where(TopicSummary.topic_id.in_(node_ids)).order_by(TopicSummary.version.desc())):
            if options.include_history or summary.topic_id not in seen:
                summaries.append({"id": summary.id, "topic_id": summary.topic_id, **await TopicService(self.db).summary_out(user_id, summary)})
            seen.add(summary.topic_id)
        wiki = list(await self.db.scalars(select(WikiEntry).where(WikiEntry.user_id == user_id, WikiEntry.kb_id == kb_id)))
        history = list(await self.db.scalars(select(MergeHistory).where(MergeHistory.kb_id == kb_id))) if options.include_history else []
        return {
            "schema_version": "knowflow.organization.v1", "restorable_backup": False,
            "library": fields(kb, "id name description tags tree_version created_at updated_at"),
            "topics": [fields(node, "id kb_id parent_id name description position origin protected") for node in nodes],
            "materials": [fields(item, "id kb_id title source_type source_url distilled_text summary extracted_knowledge collection_topic_id merge_status merged_into_id created_at updated_at" + (" original_text" if options.include_original else "")) for item in materials],
            "points": [{**fields(point, "id kb_id content_id title content importance category archived manual_edited version extraction_source"), "tags": point.tags} for point in points],
            "placements": [fields(link, "id point_id topic_id is_primary origin status confidence reason") for link in links],
            "tags": [fields(tag, "id name normalized_name") for tag in tags],
            "tag_aliases": [fields(alias, "id tag_id normalized_name") for alias in aliases],
            "point_tags": [fields(link, "id point_id tag_id") for link in point_tags],
            "summaries": summaries,
            "wiki": [fields(entry, "id kb_id question answer sources query_scope ask_count is_published created_at updated_at") for entry in wiki],
            "merge_history": [fields(item, "id target_id source_ids source_titles merged_result_id strategy summary conflicts created_at") for item in history],
        }

    @staticmethod
    def markdown(data):
        lines = [f"# {data['library']['name']}", "知识内容导出，不支持直接恢复。"]
        materials = {item["id"]: item for item in data["materials"]}
        points = {point["id"]: point for point in data["points"]}
        placed = set()
        def point_text(point):
            source = materials[point["content_id"]]
            lines.extend([f"### {point['title']}", point["content"], f"标签：{'、'.join(point['tags'])}", f"来源：[{source['title']}](#material-{source['id']}) · 库 {point['kb_id']} · 知识点 {point['id']}"])
        def branch(parent=None, depth=0):
            for node in (node for node in data["topics"] if node["parent_id"] == parent):
                lines.extend([f"{'#' * min(2 + depth, 6)} {node['name']}", node["description"]])
                for summary in data["summaries"]:
                    if summary["topic_id"] == node["id"]:
                        lines.extend([f"综述 v{summary['version']}", summary["body"], json.dumps(summary["sources"], ensure_ascii=False, default=str)])
                for link in data["placements"]:
                    if link["topic_id"] == node["id"] and link["status"] == "confirmed":
                        point_text(points[link["point_id"]]); placed.add(link["point_id"])
                branch(node["id"], depth + 1)
        branch()
        lines.append("## 未归类")
        for point in data["points"]:
            if point["id"] not in placed:
                point_text(point)
        lines.append("## 来源材料")
        for item in data["materials"]:
            lines.extend([f'<a id="material-{item["id"]}"></a>', f"### {item['title']}", f"材料 ID：{item['id']} · 收藏章节：{item['collection_topic_id'] or '未归类'}", item["source_url"] or "", item["summary"] or "", item["distilled_text"] or ""])
            if "original_text" in item:
                lines.extend(["#### 原文", item["original_text"]])
        lines.append("## Wiki")
        for entry in data["wiki"]:
            lines.extend([f"### {entry['question']}", entry["answer"] or "待更新", json.dumps(entry["sources"], ensure_ascii=False, default=str)])
        return "\n\n".join(lines)

    async def archive(self, user_id, options):
        kb_ids = list(dict.fromkeys(options.kb_ids))
        for kb_id in kb_ids:
            await KnowledgeBaseService(self.db).get_kb(user_id, kb_id)
        output = SpooledTemporaryFile(max_size=4 * 1024 * 1024, mode="w+b")
        try:
            with ZipFile(output, "w", ZIP_DEFLATED) as archive:
                archive.writestr("manifest.json", json.dumps({"schema_version": "knowflow.organization.v1", "restorable_backup": False, **options.model_dump()}))
                for kb_id in kb_ids:
                    data = await self.library(user_id, kb_id, options)
                    archive.writestr(f"{kb_id}/knowledge.json", json.dumps(data, ensure_ascii=False, default=str, indent=2))
                    if options.format == "markdown":
                        archive.writestr(f"{kb_id}/knowledge.md", self.markdown(data))
            output.seek(0)
            return output
        except Exception:
            output.close()
            raise
