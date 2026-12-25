"""Stable knowledge identities and normalized user tags during reprocessing."""
import unicodedata

from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, select, update

from app.models.knowledge_base import KnowledgeBase
from app.models.knowledge_point import KnowledgePoint
from app.models.organization import KnowledgeTag, PointTag, TagAlias, TopicNode, TopicPointLink, TopicSummary


def normalize_label(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


class ExtractedPoint(BaseModel):
    title: str = Field(min_length=1, max_length=180)
    content: str = Field(min_length=1, max_length=12000)
    category: str = Field(default="", max_length=100)
    importance: float = Field(default=0.5, ge=0, le=1)
    tags: list[str] = Field(default_factory=list, max_length=8)
    extraction_source: str = "llm"

    @field_validator("title", "content")
    @classmethod
    def nonblank(cls, value):
        if not value.strip():
            raise ValueError("知识点标题与正文不能为空")
        return value.strip()

    @field_validator("tags")
    @classmethod
    def valid_tags(cls, values):
        result = []
        for value in values:
            name = normalize_label(value)
            if not name or len(name) > 50:
                raise ValueError("标签需为 1–50 个字符")
            if name not in result:
                result.append(name)
        return result


class PointReconciliationService:
    def __init__(self, db):
        self.db = db

    async def touch(self, kb_id):
        kb = await self.db.get(KnowledgeBase, kb_id)
        affected = {str(kb_id)} | {str(value) for value in await self.db.scalars(select(TopicNode.kb_id).join(TopicPointLink, TopicPointLink.topic_id == TopicNode.id).join(KnowledgePoint, TopicPointLink.point_id == KnowledgePoint.id).where(KnowledgePoint.kb_id == kb_id))}
        await self.db.execute(update(KnowledgeBase).where(KnowledgeBase.id.in_(affected)).values(
            tree_version=KnowledgeBase.tree_version + 1,
        ))
        # Bumping versions protects in-flight work; summary staleness is marked
        # only on chapters whose actual point inputs changed.
        # Wiki invalidation is targeted by the callers that know which point/content changed.

    async def tags(self, user_id, point_id, names):
        await self.db.execute(delete(PointTag).where(PointTag.point_id == point_id))
        tag_ids = set()
        for name in names:
            normalized = normalize_label(name)
            alias = await self.db.scalar(select(TagAlias).where(
                TagAlias.user_id == user_id, TagAlias.normalized_name == normalized,
            ))
            tag = await self.db.get(KnowledgeTag, alias.tag_id) if alias else await self.db.scalar(select(KnowledgeTag).where(
                KnowledgeTag.user_id == user_id, KnowledgeTag.normalized_name == normalized,
            ))
            if tag is None:
                tag = KnowledgeTag(user_id=user_id, name=name, normalized_name=normalized)
                self.db.add(tag)
                await self.db.flush()
            if str(tag.id) not in tag_ids:
                self.db.add(PointTag(point_id=point_id, tag_id=tag.id))
                tag_ids.add(str(tag.id))
        await self.db.flush()

    async def reconcile(self, item, values, *, track_summary=True):
        validated = [ExtractedPoint.model_validate(value) for value in values]
        old = list(await self.db.scalars(select(KnowledgePoint).where(KnowledgePoint.content_id == item.id)))
        old_ids = {str(point.id) for point in old}
        from app.services.summary_dependency_service import SummaryDependencyService
        summary_dependencies = SummaryDependencyService(self.db)
        candidate_ids, before_inputs = set(), {}
        if track_summary:
            linked_topics = await summary_dependencies.linked_topic_ids(
                point_ids=old_ids
            )
            candidate_ids, before_inputs = await summary_dependencies.snapshot_candidates(
                linked_topics
            )
        def key(title, content):
            return normalize_label(title), normalize_label(content)
        matches = {}
        for point in old:
            matches.setdefault(key(point.title, point.content), []).append(point)
        kb = await self.db.get(KnowledgeBase, item.kb_id)
        retained = set()
        for value in validated:
            candidates = matches.get(key(value.title, value.content), [])
            point = next((candidate for candidate in candidates if candidate.id not in retained), None)
            if point is None:
                point = KnowledgePoint(content_id=item.id, kb_id=item.kb_id)
                self.db.add(point)
            else:
                point.version += 1
            if not point.manual_edited:
                for field in ("title", "content", "importance", "category", "extraction_source"):
                    setattr(point, field, getattr(value, field))
            point.archived = False
            await self.db.flush()
            retained.add(point.id)
            if not point.manual_edited:
                await self.tags(kb.user_id, point.id, value.tags)
        for point in old:
            if point.id not in retained:
                if not point.archived:
                    point.version += 1
                point.archived = True
                await self.db.execute(update(TopicPointLink).where(
                    TopicPointLink.point_id == point.id, TopicPointLink.origin == "manual",
                ).values(status="review", is_primary=False))
        await self.touch(item.kb_id)
        if track_summary:
            await summary_dependencies.mark_changed_topics(
                candidate_ids, before_inputs
            )
        from app.services.wiki_invalidation_service import WikiInvalidationService
        await WikiInvalidationService(self.db).sources_changed(
            str(kb.user_id),
            str(item.kb_id),
            point_ids=old_ids,
            content_ids={str(item.id)},
        )
        await self.db.flush()
