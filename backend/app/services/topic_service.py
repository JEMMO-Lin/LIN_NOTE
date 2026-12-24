"""Persistent single-library topics, manual maintenance and authoritative scopes."""
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from types import SimpleNamespace

from app.core.exceptions import AppException, NotFoundError, ValidationError
from app.models.content_item import ContentItem
from app.models.knowledge_base import KnowledgeBase
from app.models.knowledge_point import KnowledgePoint
from app.models.organization import TopicNode, TopicPointLink, TopicSummary
from app.schemas.organization import TopicCreate, TopicUpdate
from app.services.knowledge_base_service import KnowledgeBaseService
from app.schemas.knowledge_point import KnowledgePointOut

MAX_DEPTH = 6
MAX_NODES = 1000


class TopicService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def owned_node(self, user_id: str, node_id: str) -> TopicNode:
        node = await self.db.get(TopicNode, node_id)
        if node is None:
            raise NotFoundError("章节不存在")
        await KnowledgeBaseService(self.db).get_kb(user_id, str(node.kb_id))
        return node

    async def nodes(self, user_id: str, kb_id: str) -> list[TopicNode]:
        await KnowledgeBaseService(self.db).get_kb(user_id, kb_id)
        return list(await self.db.scalars(select(TopicNode).where(
            TopicNode.kb_id == kb_id,
        ).order_by(TopicNode.position, TopicNode.created_at, TopicNode.id)))

    async def detail(self, user_id: str, node_id: str) -> dict:
        node = await self.owned_node(user_id, node_id)
        scope = self.descendants(await self.nodes(user_id, str(node.kb_id)), node_id)
        points = list(await self.db.scalars(
            select(KnowledgePoint).join(ContentItem, KnowledgePoint.content_id == ContentItem.id)
            .where(KnowledgePoint.archived.is_(False), ContentItem.merge_status == "active",
                   KnowledgePoint.kb_id.in_(select(KnowledgeBase.id).where(KnowledgeBase.user_id == user_id)),
                   KnowledgePoint.id.in_(select(TopicPointLink.point_id).where(
                       TopicPointLink.topic_id.in_(scope), TopicPointLink.status == "confirmed")))
            .order_by(KnowledgePoint.importance.desc(), KnowledgePoint.id)
        ))
        materials = list(await self.db.scalars(select(ContentItem).where(
            ContentItem.merge_status == "active",
            (ContentItem.collection_topic_id.in_(scope)) | (ContentItem.id.in_([point.content_id for point in points])),
        ).order_by(ContentItem.created_at.desc(), ContentItem.id)))
        summary = await self.db.scalar(select(TopicSummary).where(
            TopicSummary.topic_id == node_id,
        ).order_by(TopicSummary.version.desc()).limit(1))
        return {
            "points": [KnowledgePointOut.model_validate(point).model_dump(mode="json") for point in points],
            "materials": [{"id": str(item.id), "title": item.title,
                           "direct": str(item.collection_topic_id) == node_id} for item in materials],
            "summary": await self.summary_out(user_id, summary) if summary else None,
        }

    async def summary_out(self, user_id, summary):
        content_ids = {source.get("content_id") for source in summary.sources if source.get("content_id")}
        available = {str(value) for value in await self.db.scalars(select(ContentItem.id).join(
            KnowledgeBase, ContentItem.kb_id == KnowledgeBase.id,
        ).where(ContentItem.id.in_(content_ids), KnowledgeBase.user_id == user_id, ContentItem.merge_status == "active"))}
        valid = bool(content_ids) and available == content_ids
        return {"body": summary.body if valid else "", "sources": summary.sources if valid else [],
                "version": summary.version, "input_version": summary.input_version,
                "dirty": summary.dirty or not valid, "unavailable": not valid,
                "created_at": summary.created_at}

    async def summary_history(self, user_id, node_id, page=1):
        await self.owned_node(user_id, node_id)
        rows = list(await self.db.scalars(select(TopicSummary).where(
            TopicSummary.topic_id == node_id,
        ).order_by(TopicSummary.version.desc()).offset((page - 1) * 20).limit(20)))
        total = await self.db.scalar(select(func.count(TopicSummary.id)).where(TopicSummary.topic_id == node_id))
        return {"versions": [await self.summary_out(user_id, row) for row in rows], "total": total, "page": page}

    async def claim_version(self, user_id: str, kb_id: str, expected: int) -> int:
        await KnowledgeBaseService(self.db).get_kb(user_id, kb_id)
        result = await self.db.execute(update(KnowledgeBase).where(
            KnowledgeBase.id == kb_id, KnowledgeBase.tree_version == expected,
        ).values(tree_version=expected + 1))
        if result.rowcount != 1:
            raise AppException("VERSION_CONFLICT", "知识结构已更新，请刷新后重试", 409)
        await self.db.execute(update(TopicSummary).where(
            TopicSummary.topic_id.in_(select(TopicNode.id).where(TopicNode.kb_id == kb_id)),
        ).values(dirty=True))
        return expected + 1

    @staticmethod
    def descendants(nodes: list[TopicNode], node_id: str) -> set[str]:
        selected = {node_id}
        while True:
            expanded = selected | {str(node.id) for node in nodes if str(node.parent_id) in selected}
            if selected == expanded:
                return selected
            selected = expanded

    @staticmethod
    def validate_structure(nodes: list[TopicNode], parent_id: str | None, moving_id: str | None = None):
        parents = {str(node.id): str(node.parent_id) if node.parent_id else None for node in nodes}
        if parent_id and parent_id not in parents:
            raise ValidationError("父章节必须属于当前知识库")
        # Validate all paths, including descendants of a moved subtree.
        parents[moving_id or "__new__"] = parent_id
        for start in parents:
            seen = set()
            current = start
            while current is not None:
                if current in seen:
                    raise ValidationError("章节不能移动到自身或其子章节中")
                seen.add(current)
                if len(seen) > MAX_DEPTH:
                    raise ValidationError(f"章节最多支持 {MAX_DEPTH} 层")
                current = parents[current]

    async def create(self, user_id: str, kb_id: str, payload: TopicCreate) -> TopicNode:
        nodes = await self.nodes(user_id, kb_id)
        if len(nodes) >= MAX_NODES:
            raise ValidationError("章节数量已达到当前知识库上限")
        self.validate_structure(nodes, payload.parent_id)
        await self.claim_version(user_id, kb_id, payload.expected_version)
        node = TopicNode(kb_id=kb_id, **payload.model_dump(exclude={"expected_version"}))
        self.db.add(node)
        await self.db.flush()
        return node

    async def edit(self, user_id: str, node_id: str, payload: TopicUpdate) -> TopicNode:
        node = await self.owned_node(user_id, node_id)
        values = payload.model_dump(exclude_unset=True, exclude={"expected_version"})
        if "parent_id" in values:
            self.validate_structure(await self.nodes(user_id, str(node.kb_id)), values["parent_id"], node_id)
        await self.claim_version(user_id, str(node.kb_id), payload.expected_version)
        old_parent = str(node.parent_id) if node.parent_id else None
        for field, value in values.items():
            if value is not None or field == "parent_id":
                setattr(node, field, value)
        # Any manual edit protects the node unless the user explicitly opts out.
        node.protected = values.get("protected", True)
        await self.db.flush()
        new_parent = str(values["parent_id"]) if values.get("parent_id") else None
        if "parent_id" in values and old_parent != new_parent:
            from app.services.wiki_invalidation_service import WikiInvalidationService
            await WikiInvalidationService(self.db).revalidate_topic_scoped(
                user_id, {str(node.kb_id)}
            )
        await self.db.refresh(node)
        return node

    async def place(self, user_id: str, point_id: str, topic_id: str | None, primary: bool, version: int, target_version=None):
        point = await self.db.get(KnowledgePoint, point_id)
        if point is None or point.archived:
            raise NotFoundError("知识点不存在或已归档")
        await KnowledgeBaseService(self.db).get_kb(user_id, str(point.kb_id))
        affected_kbs = {str(point.kb_id)}
        if topic_id:
            node = await self.owned_node(user_id, topic_id)
            affected_kbs.add(str(node.kb_id))
            if node.kb_id != point.kb_id:
                if primary:
                    raise ValidationError("库外位置只能作为关联位置，主要位置必须保留在来源库")
                if target_version is None:
                    raise ValidationError("跨库关联需要目标结构版本和显式确认")
                await self.claim_version(user_id, str(node.kb_id), target_version)
        await self.claim_version(user_id, str(point.kb_id), version)
        if topic_id is None:
            old_targets = select(TopicNode.kb_id).join(TopicPointLink, TopicPointLink.topic_id == TopicNode.id).where(TopicPointLink.point_id == point_id, TopicNode.kb_id != point.kb_id)
            old_ids = list(await self.db.scalars(old_targets))
            affected_kbs.update(str(value) for value in old_ids)
            await self.db.execute(update(KnowledgeBase).where(KnowledgeBase.id.in_(old_ids)).values(tree_version=KnowledgeBase.tree_version + 1))
            await self.db.execute(update(TopicSummary).where(TopicSummary.topic_id.in_(select(TopicNode.id).where(TopicNode.kb_id.in_(old_ids)))).values(dirty=True))
        if primary:
            await self.db.execute(update(TopicPointLink).where(
                TopicPointLink.point_id == point_id,
            ).values(is_primary=False))
        if topic_id:
            link = await self.db.scalar(select(TopicPointLink).where(
                TopicPointLink.point_id == point_id, TopicPointLink.topic_id == topic_id,
            ))
            if link is None:
                link = TopicPointLink(point_id=point_id, topic_id=topic_id)
                self.db.add(link)
            link.is_primary, link.origin, link.status = primary, "manual", "confirmed"
        else:
            await self.db.execute(delete(TopicPointLink).where(TopicPointLink.point_id == point_id))
        await self.db.flush()
        from app.services.wiki_invalidation_service import WikiInvalidationService
        await WikiInvalidationService(self.db).revalidate_topic_scoped(
            user_id, affected_kbs
        )

    async def impact(self, user_id: str, node_id: str) -> dict:
        node = await self.owned_node(user_id, node_id)
        children = list(await self.db.scalars(select(TopicNode.id).where(TopicNode.parent_id == node_id)))
        points = list(await self.db.scalars(select(TopicPointLink.point_id).where(TopicPointLink.topic_id == node_id)))
        materials = list(await self.db.scalars(select(ContentItem.id).where(ContentItem.collection_topic_id == node_id)))
        return {"children": children, "point_ids": points, "content_ids": materials, "reassign_to": node.parent_id}

    async def redirect(self, user_id: str, source_id: str, target_id: str | None, version: int):
        source = await self.owned_node(user_id, source_id)
        nodes = await self.nodes(user_id, str(source.kb_id))
        if target_id:
            target = await self.owned_node(user_id, target_id)
            if target.kb_id != source.kb_id:
                raise ValidationError("只能合并同一知识库中的章节")
            if target_id in self.descendants(nodes, source_id):
                raise ValidationError("不能合并到自身或子章节")
        prospective = [SimpleNamespace(id=node.id, parent_id=target_id if str(node.parent_id) == source_id else node.parent_id)
                       for node in nodes if str(node.id) != source_id]
        for node in prospective:
            self.validate_structure(prospective, str(node.parent_id) if node.parent_id else None, str(node.id))
        await self.claim_version(user_id, str(source.kb_id), version)
        links = list(await self.db.scalars(select(TopicPointLink).where(TopicPointLink.topic_id == source_id)))
        for link in links:
            existing = await self.db.scalar(select(TopicPointLink).where(
                TopicPointLink.point_id == link.point_id, TopicPointLink.topic_id == target_id,
            )) if target_id else None
            if existing:
                was_primary = link.is_primary
                await self.db.delete(link)
                await self.db.flush()
                existing.is_primary = existing.is_primary or was_primary
                if link.origin == "manual":
                    existing.origin = "manual"
                if link.status == "confirmed":
                    existing.status = "confirmed"
            elif target_id:
                link.topic_id = target_id
            else:
                await self.db.delete(link)
        await self.db.execute(update(ContentItem).where(
            ContentItem.collection_topic_id == source_id,
        ).values(collection_topic_id=target_id))
        await self.db.execute(update(TopicNode).where(
            TopicNode.parent_id == source_id,
        ).values(parent_id=target_id))
        await self.db.flush()
        source_kb_id = str(source.kb_id)
        await self.db.delete(source)
        await self.db.flush()
        from app.services.wiki_invalidation_service import WikiInvalidationService
        await WikiInvalidationService(self.db).revalidate_topic_scoped(
            user_id, {source_kb_id}
        )

    async def delete(self, user_id: str, node_id: str, version: int):
        node = await self.owned_node(user_id, node_id)
        await self.redirect(user_id, node_id, str(node.parent_id) if node.parent_id else None, version)
