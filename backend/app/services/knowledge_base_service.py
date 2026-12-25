"""知识库服务

对应架构文档 3.1 节。
职责：知识库的创建、管理、权限控制。
"""
from collections import Counter
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundError, PermissionError
from app.models.knowledge_base import KnowledgeBase
from app.models.content_item import ContentItem
from app.models.merge_history import MergeHistory
from app.schemas.knowledge_base import (
    KBStats,
    KnowledgeBaseCreate,
    KnowledgeBaseUpdate,
)


class KnowledgeBaseService:
    """知识库应用服务"""

    def __init__(self, db: AsyncSession):
        self.db = db

    async def create_kb(self, user_id: str, payload: KnowledgeBaseCreate) -> KnowledgeBase:
        """创建知识库"""
        if payload.folder_id:
            from app.services.folder_service import FolderService
            await FolderService(self.db).owned(user_id, payload.folder_id)
        kb = KnowledgeBase(user_id=user_id, **payload.model_dump())
        self.db.add(kb)
        await self.db.flush()
        if kb.folder_id:
            from app.services.wiki_invalidation_service import WikiInvalidationService
            await WikiInvalidationService(self.db).folder_changed(
                user_id, {str(kb.folder_id)}
            )
        return kb

    async def get_kb(self, user_id: str, kb_id: str) -> KnowledgeBase:
        """获取知识库（含权限校验）"""
        kb = await self.db.get(KnowledgeBase, kb_id)
        if kb is None:
            raise NotFoundError("知识库不存在")
        if str(kb.user_id) != user_id:
            raise PermissionError("无权访问该知识库")
        return kb

    async def list_kbs(self, user_id: str) -> list[KnowledgeBase]:
        """列出用户的知识库"""
        result = await self.db.execute(
            select(KnowledgeBase)
            .where(KnowledgeBase.user_id == user_id)
            .order_by(KnowledgeBase.created_at.desc())
        )
        return list(result.scalars().all())

    async def update_kb(
        self, user_id: str, kb_id: str, payload: KnowledgeBaseUpdate
    ) -> KnowledgeBase:
        """更新知识库"""
        kb = await self.get_kb(user_id, kb_id)
        values = payload.model_dump(exclude_unset=True)
        expected = values.pop("expected_version", None)
        template_id_provided = "summary_template_id" in values
        template_id = values.pop("summary_template_id", None)
        if template_id_provided:
            if template_id is not None:
                from app.services.template_service import TemplateService
                await TemplateService(self.db).get_template(user_id, template_id)
            next_settings = dict(
                values.get("settings")
                if values.get("settings") is not None
                else (kb.settings or {})
            )
            if template_id is None:
                next_settings.pop("summary_template_id", None)
            else:
                next_settings["summary_template_id"] = template_id
            values["settings"] = next_settings
        folder_change = None
        if "folder_id" in values:
            from app.services.folder_service import FolderService
            from app.core.exceptions import AppException
            if values["folder_id"]:
                await FolderService(self.db).owned(user_id, values["folder_id"])
            claimed = await self.db.execute(update(KnowledgeBase).where(KnowledgeBase.id == kb_id, KnowledgeBase.version == expected).values(version=KnowledgeBase.version + 1))
            if claimed.rowcount != 1:
                raise AppException("VERSION_CONFLICT", "知识库已更新，移动前请刷新", 409)
            old_folder = str(kb.folder_id) if kb.folder_id else None
            new_folder = str(values["folder_id"]) if values["folder_id"] else None
            if old_folder != new_folder:
                folder_change = {value for value in (old_folder, new_folder) if value}
        for field, value in values.items():
            setattr(kb, field, value)
        await self.db.flush()
        if folder_change:
            from app.services.wiki_invalidation_service import WikiInvalidationService
            await WikiInvalidationService(self.db).folder_changed(
                user_id, folder_change
            )
        await self.db.refresh(kb)
        return kb

    async def delete_kb(self, user_id: str, kb_id: str) -> None:
        """删除知识库（级联删除内容与知识点）"""
        kb = await self.get_kb(user_id, kb_id)
        from app.models.knowledge_point import KnowledgePoint
        from app.services.point_reconciliation_service import PointReconciliationService
        from app.services.summary_dependency_service import SummaryDependencyService
        from app.services.wiki_invalidation_service import WikiInvalidationService
        wiki_invalidation = WikiInvalidationService(self.db)
        summary_dependencies = SummaryDependencyService(self.db)
        references = await wiki_invalidation.capture_kb_references(kb_id)
        kb_point_ids = set(
            str(value)
            for value in await self.db.scalars(
                select(KnowledgePoint.id).where(KnowledgePoint.kb_id == kb_id)
            )
        )
        linked_topics = await summary_dependencies.linked_topic_ids(
            point_ids=kb_point_ids
        )
        candidate_ids, before_inputs = await summary_dependencies.snapshot_candidates(
            linked_topics
        )
        await PointReconciliationService(self.db).touch(kb_id)
        # Clear self-references before the ORM deletes all content in this KB.
        await self.db.execute(
            update(ContentItem)
            .where(ContentItem.kb_id == kb_id)
            .values(merged_into_id=None)
        )
        await self.db.execute(delete(MergeHistory).where(MergeHistory.kb_id == kb_id))
        await self.db.delete(kb)
        await self.db.flush()
        if candidate_ids:
            # Only surviving chapters whose input actually lost points become
            # stale; the deleted library's summaries were removed by cascade.
            await summary_dependencies.mark_changed_topics(
                candidate_ids, before_inputs
            )
        # Surviving entries are rechecked against the post-deletion state.
        await wiki_invalidation.kb_deleted(
            user_id,
            kb_id,
            point_ids=references["point_ids"],
            content_ids=references["content_ids"],
        )

    async def get_kb_stats(self, user_id: str, kb_id: str) -> KBStats:
        """获取知识库统计信息"""
        from sqlalchemy import func

        from app.models.knowledge_point import KnowledgePoint

        await self.get_kb(user_id, kb_id)

        content_count = await self.db.scalar(
            select(func.count(ContentItem.id)).where(
                ContentItem.kb_id == kb_id,
                ContentItem.merge_status == "active",
            )
        )
        kp_count = await self.db.scalar(
            select(func.count(KnowledgePoint.id))
            .join(ContentItem, KnowledgePoint.content_id == ContentItem.id)
            .where(
                KnowledgePoint.kb_id == kb_id,
                KnowledgePoint.archived.is_(False),
                ContentItem.merge_status == "active",
            )
        )
        last_updated = await self.db.scalar(
            select(func.max(ContentItem.updated_at)).where(ContentItem.kb_id == kb_id)
        )
        today = datetime.now(timezone.utc).date()
        first_day = today - timedelta(days=6)
        created_dates = await self.db.scalars(
            select(ContentItem.created_at).where(
                ContentItem.kb_id == kb_id,
                ContentItem.merge_status == "active",
                ContentItem.created_at >= datetime.combine(
                    first_day, datetime.min.time(), tzinfo=timezone.utc
                ),
            )
        )
        counts = Counter(value.date() for value in created_dates)
        days = [first_day + timedelta(days=offset) for offset in range(7)]
        return KBStats(
            kb_id=kb_id,
            content_count=content_count or 0,
            knowledge_point_count=kp_count or 0,
            last_updated=last_updated,
            daily_growth=[
                {"date": day, "count": counts[day]} for day in days
            ],
        )
