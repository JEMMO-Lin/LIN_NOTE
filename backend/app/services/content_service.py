"""内容服务

对应架构文档 3.2 节。
职责：内容接入、解析、存储、管理。
通过 ParserFactory 调度解析器，解析后写入 content_items 并触发索引。
支持 AI 后处理：摘要生成、知识点提取。
"""
import logging
from collections.abc import Awaitable, Callable
from typing import Optional

from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundError, PermissionError, ValidationError
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from app.models.knowledge_base import KnowledgeBase
from app.models.merge_history import MergeHistory
from app.schemas.content_item import ContentUpdate
from app.services.point_reconciliation_service import PointReconciliationService
from app.services.interfaces.content_parser import ParseResult

logger = logging.getLogger(__name__)


class ProcessingCancelled(Exception):
    """Raised when the current AI processing job has been cancelled or replaced."""


class ContentService:
    """内容应用服务"""

    def __init__(
        self,
        db: AsyncSession,
        parser_factory,
        indexer=None,
        ai_service=None,
    ):
        self.db = db
        self.parser_factory = parser_factory
        self.indexer = indexer
        self.ai = ai_service

    async def import_from_url(self, url: str, kb_id: str, user_id: str) -> ContentItem:
        """从 URL 导入：通过解析器抓取并结构化"""
        await self._ensure_kb_access(kb_id, user_id)
        parser = self.parser_factory.get_parser(url, "url")
        result = await parser.parse(url)
        return await self._save_content(kb_id, result)

    async def import_from_text(
        self, text: str, kb_id: str, user_id: str, title: Optional[str] = None
    ) -> ContentItem:
        """从纯文本导入"""
        await self._ensure_kb_access(kb_id, user_id)
        parser = self.parser_factory.get_parser(text, "text")
        result = await parser.parse(text, title=title)
        return await self._save_content(kb_id, result)

    async def import_from_image(self, image: bytes, kb_id: str, user_id: str) -> ContentItem:
        """从图片导入：走 OCR 解析"""
        await self._ensure_kb_access(kb_id, user_id)
        parser = self.parser_factory.get_parser("", "image")
        result = await parser.parse(image)
        if not result.content.strip():
            raise ValidationError("没有从图片中识别到文字，请换一张更清晰的图片")
        return await self._save_content(kb_id, result)

    async def import_from_browser_capture(
        self, payload: dict, kb_id: str, user_id: str
    ) -> ContentItem:
        """Import text/media observed in the user's authenticated browser."""
        await self._ensure_kb_access(kb_id, user_id)
        parser = self.parser_factory.get_parser("", "browser")
        result = await parser.parse(payload)
        return await self._save_content(kb_id, result)

    async def _save_content(self, kb_id: str, parsed: ParseResult) -> ContentItem:
        """持久化解析结果并触发索引"""
        item = ContentItem(
            kb_id=kb_id,
            source_type=parsed.source_type,
            source_url=parsed.source_url,
            title=parsed.title,
            original_text=parsed.content,
            metadata_json=parsed.metadata,
            status="pending",
        )
        self.db.add(item)
        await self.db.flush()

        # 触发向量化索引
        if self.indexer is not None:
            await self.indexer.index_content(item)

        return item

    async def apply_import_metadata(self, item, user_id, title, topic_id=None):
        from app.services.topic_service import TopicService
        if not title.strip():
            raise ValidationError("请填写材料标题")
        if topic_id:
            node = await TopicService(self.db).owned_node(user_id, topic_id)
            if node.kb_id != item.kb_id and str(node.kb_id) != str(item.kb_id):
                raise ValidationError("收藏章节必须属于材料所在知识库")
        item.title, item.collection_topic_id = title.strip(), topic_id
        item.metadata_json = {key: value for key, value in (item.metadata_json or {}).items() if key != "auto_title"}
        await PointReconciliationService(self.db).touch(item.kb_id)
        await self.db.flush()
        return item

    async def process_with_ai(
        self,
        content_id: str,
        style: str = "medium",
        template_fields: list[dict] | None = None,
        cancel_check: Callable[[], Awaitable[None]] | None = None,
        job_id: str | None = None,
    ) -> ContentItem:
        """提纯原始材料，并仅基于提纯正文生成摘要和知识切片。"""
        item = await self.get_content(content_id)
        if self.ai is None:
            logger.warning("AI 服务未配置，跳过后处理")
            return item

        original_text = item.original_text
        merged_ids = (item.metadata_json or {}).get("merged_from", [])
        if merged_ids:
            sources = await self.db.scalars(
                select(ContentItem).where(
                    ContentItem.id.in_(merged_ids), ContentItem.kb_id == item.kb_id,
                )
            )
            source_texts = {str(source.id): source.original_text for source in sources}
            original_parts = [original_text]
            for source_id in merged_ids:
                if source_id in source_texts:
                    original_parts.append(source_texts[source_id])
            original_text = "\n\n".join(original_parts)
        source_type = item.source_type
        # Do not keep a database read transaction open during slow provider
        # calls. This is especially important for SQLite: the cancel endpoint
        # must be able to persist its terminal state immediately.
        await self.db.rollback()

        try:
            # 1. 所有来源先经过同一套语义提纯，原文只用于溯源。
            if cancel_check is not None:
                await cancel_check()
            distillation = await self.ai.distill_content(
                original_text, source_type=source_type
            )
            if cancel_check is not None:
                await cancel_check()
            distilled_text = str(distillation.get("distilled_text", "")).strip()
            main_topic = str(distillation.get("main_topic", "")).strip()

            # 2. 摘要只阅读提纯文本，避免推广信息二次进入结构化字段。
            if not distilled_text:
                summary_result = {
                    "summary": "未识别到可沉淀的知识内容。",
                    "points": [],
                }
            else:
                summary_result = await self.ai.summarize(
                    distilled_text, style=style, fields=template_fields
                )
            if cancel_check is not None:
                await cancel_check()

            extracted_knowledge = {
                **summary_result,
                "distillation": {
                    "main_topic": main_topic,
                    "key_information": distillation.get("key_information", []),
                    "removed_noise_types": distillation.get("removed_noise_types", []),
                    "method": distillation.get("method", "llm"),
                },
            }

            # 3. 知识点就是检索切片，同样不得回读原始噪声文本。
            points = (
                await self.ai.extract_knowledge_points(distilled_text)
                if distilled_text
                else []
            )
            if cancel_check is not None:
                await cancel_check()

            # Do not mutate persisted content until all expensive work has
            # completed and the final cancellation checkpoint has passed.
            if job_id is not None:
                claim = await self.db.execute(
                    update(ContentItem)
                    .where(
                        ContentItem.id == content_id,
                        ContentItem.status == "pending",
                        ContentItem.metadata_json["processing_job_id"].as_string()
                        == job_id,
                    )
                    .values(status="finalizing")
                    .execution_options(synchronize_session=False)
                )
                if claim.rowcount != 1:
                    await self.db.rollback()
                    raise ProcessingCancelled()

            item = await self.get_content(content_id)
            if item.status == "cancelled":
                raise ProcessingCancelled()
            item.distilled_text = distilled_text
            if main_topic and (item.metadata_json or {}).get("auto_title"):
                item.title = main_topic[:500]
            item.summary = self._summary_text(summary_result)
            item.extracted_knowledge = extracted_knowledge
            item.metadata_json = {
                key: value
                for key, value in (item.metadata_json or {}).items()
                if key not in {"processing_job_id", "processing_error"}
            }
            await PointReconciliationService(self.db).reconcile(item, points)

            item.status = "processed"
            await self.db.flush()
            logger.info("AI 处理完成: content_id=%s, points=%d", content_id, len(points))

        except ProcessingCancelled:
            raise
        except Exception as e:
            logger.error("AI 处理失败: content_id=%s, error=%s", content_id, e)
            item.status = "failed"
            await self.db.flush()
            raise

        return item

    async def get_content(
        self, content_id: str, user_id: str | None = None
    ) -> ContentItem:
        item = await self.db.get(ContentItem, content_id)
        if item is None:
            raise NotFoundError("内容不存在")
        if user_id is not None:
            await self._ensure_kb_access(str(item.kb_id), user_id)
        return item

    async def list_contents(
        self,
        kb_id: str,
        status: Optional[str] = None,
        page: int = 1,
        page_size: int = 20,
        user_id: str | None = None,
        source_type: Optional[str] = None,
        keyword: Optional[str] = None,
        sort_by: str = "newest",
        include_merged: bool = False,
        topic_id: str | None = None,
        unclassified: bool = False,
    ) -> tuple[list[ContentItem], int]:
        """分页列出内容"""
        from sqlalchemy import func

        if user_id is not None:
            await self._ensure_kb_access(kb_id, user_id)
        stmt = select(ContentItem).where(ContentItem.kb_id == kb_id)
        if status:
            stmt = stmt.where(ContentItem.status == status)
        if source_type:
            stmt = stmt.where(ContentItem.source_type == source_type)
        if keyword:
            pattern = f"%{keyword}%"
            stmt = stmt.where(
                or_(
                    ContentItem.title.ilike(pattern),
                    ContentItem.summary.ilike(pattern),
                    ContentItem.original_text.ilike(pattern),
                )
            )
        if not include_merged:
            stmt = stmt.where(ContentItem.merge_status == "active")
        if topic_id:
            from app.services.topic_service import TopicService
            from app.models.organization import TopicPointLink
            topic_service = TopicService(self.db)
            node = await topic_service.owned_node(user_id, topic_id)
            if str(node.kb_id) != kb_id:
                raise ValidationError("筛选章节不属于当前知识库")
            scope = topic_service.descendants(await topic_service.nodes(user_id, kb_id), topic_id)
            point_materials = select(KnowledgePoint.content_id).where(
                KnowledgePoint.archived.is_(False), KnowledgePoint.id.in_(select(TopicPointLink.point_id).where(
                    TopicPointLink.topic_id.in_(scope), TopicPointLink.status == "confirmed",
                )),
            )
            stmt = stmt.where(or_(ContentItem.collection_topic_id.in_(scope), ContentItem.id.in_(point_materials)))
        elif unclassified:
            stmt = stmt.where(ContentItem.collection_topic_id.is_(None))

        total = await self.db.scalar(
            select(func.count()).select_from(stmt.subquery())
        )
        stmt = (
            stmt.order_by(
                ContentItem.created_at.asc()
                if sort_by == "oldest"
                else ContentItem.title.asc()
                if sort_by == "title"
                else ContentItem.created_at.desc(),
                ContentItem.id.asc(),
            )
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        result = await self.db.execute(stmt)
        return list(result.scalars().all()), total or 0

    async def update_content(
        self, content_id: str, user_id: str, payload: ContentUpdate
    ) -> ContentItem:
        item = await self.get_content(content_id, user_id)
        data = payload.model_dump(exclude_unset=True)
        expected_version = data.pop("expected_tree_version", None)
        touched_fields = set(data)
        original_changed = "original_text" in data and data["original_text"] != item.original_text
        archive_points = original_changed and "distilled_text" not in data
        summary_dependencies = None
        candidate_ids, before_inputs = set(), {}
        if archive_points:
            from app.services.summary_dependency_service import SummaryDependencyService
            summary_dependencies = SummaryDependencyService(self.db)
            linked_topics = await summary_dependencies.linked_topic_ids(
                content_ids={str(item.id)}
            )
            candidate_ids, before_inputs = await summary_dependencies.snapshot_candidates(
                linked_topics
            )
        if "collection_topic_id" in data:
            from app.services.topic_service import TopicService
            if expected_version is None:
                raise ValidationError("修改收藏章节需要当前知识结构版本")
            topic_id = data["collection_topic_id"]
            if topic_id:
                node = await TopicService(self.db).owned_node(user_id, topic_id)
                if str(node.kb_id) != str(item.kb_id):
                    raise ValidationError("收藏章节必须属于当前知识库")
            await TopicService(self.db).claim_version(user_id, str(item.kb_id), expected_version)
        if "metadata" in data:
            item.metadata_json = data.pop("metadata")
        for key, value in data.items():
            setattr(item, key, value)
        if archive_points:
            item.distilled_text = None
            item.summary = None
            item.extracted_knowledge = None
            item.status = "pending"
            await self.db.execute(update(KnowledgePoint).where(
                KnowledgePoint.content_id == item.id,
            ).values(archived=True))
            await PointReconciliationService(self.db).touch(item.kb_id)
            await summary_dependencies.mark_changed_topics(
                candidate_ids, before_inputs
            )
        if touched_fields:
            # Any material edit/move is a related source change; other entries stay intact.
            from app.services.wiki_invalidation_service import WikiInvalidationService
            await WikiInvalidationService(self.db).sources_changed(
                user_id, str(item.kb_id), content_ids={str(item.id)}
            )
        await self.db.flush()
        await self.db.refresh(item)
        return item

    async def delete_content(self, content_id: str, user_id: str) -> None:
        item = await self.get_content(content_id, user_id)
        from app.services.summary_dependency_service import SummaryDependencyService
        summary_dependencies = SummaryDependencyService(self.db)
        merged_source_ids = set(
            str(value)
            for value in await self.db.scalars(
                select(ContentItem.id).where(
                    ContentItem.merged_into_id == item.id
                )
            )
        )
        linked_topics = await summary_dependencies.linked_topic_ids(
            content_ids={str(item.id), *merged_source_ids}
        )
        candidate_ids, before_inputs = await summary_dependencies.snapshot_candidates(
            linked_topics
        )
        await PointReconciliationService(self.db).touch(item.kb_id)
        from app.services.wiki_invalidation_service import WikiInvalidationService
        await WikiInvalidationService(self.db).sources_changed(
            user_id, str(item.kb_id), content_ids={str(item.id)}
        )
        await self.db.execute(
            delete(MergeHistory).where(or_(
                MergeHistory.target_id == item.id,
                MergeHistory.merged_result_id == item.id,
            ))
        )
        await self.db.execute(
            update(ContentItem)
            .where(ContentItem.merged_into_id == item.id)
            .values(merged_into_id=None, merge_status="active")
        )
        await self.db.delete(item)
        await self.db.flush()
        await summary_dependencies.mark_changed_topics(
            candidate_ids, before_inputs
        )

    async def _ensure_kb_access(self, kb_id: str, user_id: str) -> KnowledgeBase:
        kb = await self.db.get(KnowledgeBase, kb_id)
        if kb is None:
            raise NotFoundError("知识库不存在")
        if str(kb.user_id) != user_id:
            raise PermissionError("无权访问该知识库")
        return kb

    @staticmethod
    def _summary_text(result: dict) -> str:
        if result.get("summary"):
            return str(result["summary"])
        parts = []
        for value in result.values():
            if isinstance(value, str) and value.strip():
                parts.append(value.strip())
            elif isinstance(value, list):
                parts.extend(str(item) for item in value[:3] if str(item).strip())
            if len(parts) >= 3:
                break
        return "；".join(parts)[:600]
