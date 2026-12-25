"""知识点、知识树和知识问答服务。"""
from dataclasses import dataclass

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundError, PermissionError
from app.core.config import settings
from app.models.knowledge_base import KnowledgeBase
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from app.schemas.knowledge_point import KnowledgePointUpdate
from app.services.ai_service import AIService
from app.services.search_service import SearchService
from app.services.interfaces.search_service import SearchHit
from app.services.wiki_service import WikiService
from app.services.point_reconciliation_service import PointReconciliationService


@dataclass
class AnswerResult:
    answer: str
    hits: list[SearchHit]
    answer_source: str = "rag"
    answer_degraded: bool = False
    wiki_hit: bool = False
    ask_count: int = 0
    wiki_entry_id: str | None = None
    wiki_created: bool = False


class KnowledgeService:
    def __init__(
        self,
        db: AsyncSession,
        ai_service: AIService | None = None,
        search_service: SearchService | None = None,
    ):
        self.db = db
        self.ai = ai_service
        self.search = search_service

    async def list_points(
        self,
        user_id: str,
        kb_id: str,
        content_id: str | None = None,
        category: str | None = None,
    ) -> list[KnowledgePoint]:
        await self._ensure_kb_access(user_id, kb_id)
        stmt = (
            select(KnowledgePoint)
            .join(ContentItem, KnowledgePoint.content_id == ContentItem.id)
            .where(
                KnowledgePoint.kb_id == kb_id,
                KnowledgePoint.archived.is_(False),
                ContentItem.merge_status == "active",
            )
        )
        if content_id:
            stmt = stmt.where(KnowledgePoint.content_id == content_id)
        if category:
            stmt = stmt.where(KnowledgePoint.category == category)
        result = await self.db.execute(
            stmt.order_by(KnowledgePoint.importance.desc(), KnowledgePoint.created_at.desc())
        )
        return list(result.scalars().all())

    async def get_point(self, user_id: str, point_id: str) -> KnowledgePoint:
        point = await self.db.get(KnowledgePoint, point_id)
        if point is None:
            raise NotFoundError("知识点不存在")
        await self._ensure_kb_access(user_id, str(point.kb_id))
        return point

    async def update_point(
        self, user_id: str, point_id: str, payload: KnowledgePointUpdate
    ) -> KnowledgePoint:
        point = await self.get_point(user_id, point_id)
        values = payload.model_dump(exclude_unset=True)
        expected = values.pop("expected_version")
        from app.services.summary_dependency_service import SummaryDependencyService
        summary_dependencies = SummaryDependencyService(self.db)
        direct_candidates = await summary_dependencies.linked_topic_ids(
            point_ids={str(point_id)}
        )
        candidate_ids, before_inputs = await summary_dependencies.snapshot_candidates(
            direct_candidates
        )
        from app.core.exceptions import AppException
        claimed = await self.db.execute(update(KnowledgePoint).where(
            KnowledgePoint.id == point_id, KnowledgePoint.version == expected,
        ).values(version=expected + 1))
        if claimed.rowcount != 1:
            raise AppException("VERSION_CONFLICT", "知识点已修改，请刷新后重试", 409)
        tags = values.pop("tags", None)
        if tags is not None:
            from app.services.point_reconciliation_service import ExtractedPoint
            validated = ExtractedPoint(title=point.title, content=point.content, tags=tags)
            await PointReconciliationService(self.db).tags(user_id, point.id, validated.tags)
        for key, value in values.items():
            setattr(point, key, value)
        point.manual_edited = True
        await PointReconciliationService(self.db).touch(point.kb_id)
        await summary_dependencies.mark_changed_topics(
            candidate_ids, before_inputs
        )
        from app.services.wiki_invalidation_service import WikiInvalidationService
        await WikiInvalidationService(self.db).sources_changed(
            user_id, str(point.kb_id), point_ids={str(point_id)}
        )
        await self.db.flush()
        await self.db.refresh(point)
        await self.db.refresh(point, ["tag_records"])
        return point

    async def delete_point(self, user_id: str, point_id: str) -> None:
        point = await self.get_point(user_id, point_id)
        from app.services.summary_dependency_service import SummaryDependencyService
        summary_dependencies = SummaryDependencyService(self.db)
        direct_candidates = await summary_dependencies.linked_topic_ids(
            point_ids={str(point_id)}
        )
        candidate_ids, before_inputs = await summary_dependencies.snapshot_candidates(
            direct_candidates
        )
        await PointReconciliationService(self.db).touch(point.kb_id)
        from app.services.wiki_invalidation_service import WikiInvalidationService
        await WikiInvalidationService(self.db).sources_changed(
            user_id, str(point.kb_id), point_ids={str(point_id)}
        )
        await self.db.delete(point)
        await self.db.flush()
        await summary_dependencies.mark_changed_topics(
            candidate_ids, before_inputs
        )

    async def build_tree(self, user_id: str, kb_id: str) -> dict:
        from app.services.topic_service import TopicService
        nodes = await TopicService(self.db).nodes(user_id, kb_id)
        return {"nodes": [{"id": str(node.id), "label": node.name, "importance": 0.5} for node in nodes],
                "edges": [{"source": str(node.parent_id), "target": str(node.id), "relation": "contains"} for node in nodes if node.parent_id]}

    async def answer(
        self, user_id: str, question: str, kb_id: str | None, top_k: int
    ) -> tuple[str, list]:
        """Backward-compatible answer API returning the original tuple."""
        result = await self.answer_with_meta(user_id, question, kb_id, top_k)
        return result.answer, result.hits

    async def answer_with_meta(
        self,
        user_id: str,
        question: str,
        kb_id: str | None,
        top_k: int,
        topic_id: str | None = None,
        kb_ids=None,
        folder_id=None,
        content_ids=None,
    ) -> AnswerResult:
        from app.services.folder_service import FolderService
        resolved = await FolderService(self.db).resolve_scope(
            user_id, kb_id, kb_ids, folder_id, topic_id, content_ids
        )
        query_scope = resolved if kb_ids is not None or folder_id or content_ids is not None else None
        wiki_kb_id = kb_id
        if content_ids is not None:
            # Keep a single-library entry visible in that library; multi-library
            # selected-source entries are stored as user-scoped entries.
            wiki_kb_id = resolved["kb_ids"][0] if len(resolved["kb_ids"]) == 1 else None
        if topic_id:
            from app.services.topic_service import TopicService
            from app.core.exceptions import ValidationError
            node = await TopicService(self.db).owned_node(user_id, topic_id)
            if kb_id and str(node.kb_id) != kb_id:
                raise ValidationError("章节与问答知识库不一致")
            kb_id = str(node.kb_id)
            wiki_kb_id = kb_id
            query_scope = {"kb_ids": [kb_id], "topic_id": topic_id, "include_descendants": True}
        if kb_id:
            await self._ensure_kb_access(user_id, kb_id)
        if self.search is None or self.ai is None:
            return AnswerResult("知识问答服务尚未配置。", [])
        if not resolved["kb_ids"]:
            # Explicit empty ranges (e.g. an empty folder) must not reach a
            # legacy saved answer or the model.
            return AnswerResult(
                "当前范围内没有找到可用于回答的资料，请调整范围或补充资料后再试。",
                [],
            )

        wiki: WikiService | None = None
        wiki_entry = None
        validation_scope = (
            query_scope
            if query_scope is not None
            else ({"kb_ids": [kb_id]} if kb_id else None)
        )
        if settings.llm_wiki_enabled:
            wiki = WikiService(self.db, settings.llm_wiki_publish_threshold)
            lookup = await wiki.lookup_for_answer(
                user_id,
                question,
                wiki_kb_id,
                query_scope=query_scope,
                validation_scope=validation_scope,
            )
            if lookup is not None:
                wiki_entry = lookup.entry
                if lookup.is_hit:
                    return AnswerResult(
                        answer=wiki_entry.answer or "",
                        hits=wiki.restore_sources(wiki_entry),
                        answer_source="wiki",
                        wiki_hit=True,
                        ask_count=wiki_entry.ask_count,
                        wiki_entry_id=str(wiki_entry.id),
                    )

        hits = await self.search.search_documents(
            question, kb_id, mode="hybrid", top_k=top_k
        )
        if not hits and kb_id and topic_id is None and kb_ids is None and folder_id is None and content_ids is None:
            # Database fallback is limited to slices generated after distillation.
            result = await self.db.execute(
                select(KnowledgePoint)
                .join(ContentItem, KnowledgePoint.content_id == ContentItem.id)
                .where(
                    KnowledgePoint.kb_id == kb_id,
                    KnowledgePoint.archived.is_(False),
                    ContentItem.merge_status == "active",
                    ContentItem.distilled_text.is_not(None),
                )
                .order_by(KnowledgePoint.importance.desc())
                .limit(top_k)
            )
            points = list(result.scalars().all())
            hits = [
                SearchHit(
                    point_id=str(point.id),
                    title=point.title,
                    content=point.content,
                    score=max(0.35, point.importance * 0.7),
                    content_id=str(point.content_id),
                    kb_id=str(point.kb_id),
                )
                for point in points[:top_k]
            ]
        if kb_id is None and content_ids is None:
            allowed = await self._allowed_kb_ids(user_id)
            hits = [hit for hit in hits if hit.kb_id in allowed]
        if not hits:
            # Do not call the model or publish an unsupported answer when the
            # selected scope has no eligible material.
            return AnswerResult(
                answer="当前范围内没有找到可用于回答的资料，请调整范围或补充资料后再试。",
                hits=[],
                ask_count=wiki_entry.ask_count if wiki_entry is not None else 0,
                wiki_entry_id=str(wiki_entry.id) if wiki_entry is not None else None,
                wiki_created=False,
            )
        context = "\n\n".join(
            f"[{index + 1}] {hit.title}\n{hit.content}"
            for index, hit in enumerate(hits)
        )
        answer = await self.ai.answer(question, context)
        answer_meta = getattr(self.ai, "last_answer_meta", None) or {}
        if answer_meta.get("degraded"):
            # Preserve the local excerpt for the user, but never treat the
            # failed model call as a saved/publishable curated answer.
            return AnswerResult(
                answer=answer,
                hits=hits,
                answer_source="rag",
                answer_degraded=True,
                wiki_hit=False,
                ask_count=wiki_entry.ask_count if wiki_entry is not None else 0,
                wiki_entry_id=str(wiki_entry.id) if wiki_entry is not None else None,
                wiki_created=False,
            )
        wiki_created = False
        if wiki is not None:
            wiki_entry, wiki_created = await wiki.save_learned_answer(
                user_id,
                question,
                wiki_kb_id,
                query_scope,
                wiki_entry,
                answer,
                hits,
            )
        return AnswerResult(
            answer=answer,
            hits=hits,
            ask_count=wiki_entry.ask_count if wiki_entry is not None else 0,
            wiki_entry_id=str(wiki_entry.id) if wiki_entry is not None else None,
            wiki_created=wiki_created,
        )

    async def _allowed_kb_ids(self, user_id: str) -> set[str]:
        result = await self.db.execute(
            select(KnowledgeBase.id).where(KnowledgeBase.user_id == user_id)
        )
        return {str(value) for value in result.scalars().all()}

    async def _ensure_kb_access(self, user_id: str, kb_id: str) -> None:
        kb = await self.db.get(KnowledgeBase, kb_id)
        if kb is None:
            raise NotFoundError("知识库不存在")
        if str(kb.user_id) != user_id:
            raise PermissionError("无权访问该知识库")
