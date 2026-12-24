from sqlalchemy import select, update
from app.core.exceptions import AppException, NotFoundError, ValidationError
from app.models.folder import Folder
from app.models.knowledge_base import KnowledgeBase


class FolderService:
    def __init__(self, db):
        self.db = db

    async def owned(self, user_id, folder_id):
        row = await self.db.get(Folder, folder_id)
        if row is None or str(row.user_id) != str(user_id):
            raise NotFoundError("文件夹不存在")
        return row

    async def list(self, user_id):
        rows = await self.db.scalars(
            select(Folder)
            .where(Folder.user_id == user_id)
            .order_by(Folder.position, Folder.created_at)
        )
        return [self.public(row) for row in rows]

    @staticmethod
    def public(row):
        return {
            "id": str(row.id),
            "name": row.name,
            "position": row.position,
            "auto_classify": row.auto_classify,
            "version": row.version,
        }

    async def invalidate(self, user_id, folder_ids=None):
        """Invalidate folder-scoped answers whose folder membership changed."""
        from app.services.wiki_invalidation_service import WikiInvalidationService
        if folder_ids is None:
            rows = list(
                await self.db.scalars(
                    select(Folder.id).where(Folder.user_id == user_id)
                )
            )
            folder_ids = {str(value) for value in rows}
        await WikiInvalidationService(self.db).folder_changed(user_id, folder_ids)

    async def create(self, user_id, payload):
        row = Folder(user_id=user_id, **payload.model_dump())
        self.db.add(row)
        await self.db.flush()
        return row

    async def claim(self, user_id, folder_id, version):
        row = await self.owned(user_id, folder_id)
        result = await self.db.execute(
            update(Folder)
            .where(Folder.id == folder_id, Folder.version == version)
            .values(version=version + 1)
        )
        if result.rowcount != 1:
            raise AppException("VERSION_CONFLICT", "文件夹已更新，请刷新", 409)
        return row

    async def edit(self, user_id, folder_id, payload):
        row = await self.claim(user_id, folder_id, payload.expected_version)
        for field, value in payload.model_dump(exclude={"expected_version"}).items():
            setattr(row, field, value)
        await self.db.flush()
        await self.db.refresh(row)
        return row

    async def delete(self, user_id, folder_id, version):
        row = await self.claim(user_id, folder_id, version)
        await self.db.execute(
            update(KnowledgeBase)
            .where(KnowledgeBase.folder_id == folder_id)
            .values(folder_id=None, version=KnowledgeBase.version + 1)
        )
        await self.db.delete(row)
        await self.db.flush()
        # Recheck folder-scoped answers against the post-deletion state.
        await self.invalidate(user_id, {str(folder_id)})

    async def resolve_scope(
        self,
        user_id,
        kb_id=None,
        kb_ids=None,
        folder_id=None,
        topic_id=None,
        content_ids=None,
    ):
        from app.models.content_item import ContentItem
        from app.services.knowledge_base_service import KnowledgeBaseService
        from app.services.topic_service import TopicService

        selectors = [
            bool(kb_id),
            kb_ids is not None,
            bool(folder_id),
            content_ids is not None,
        ]
        if sum(selectors) > 1 or (
            topic_id and (kb_ids is not None or folder_id or content_ids is not None)
        ):
            raise ValidationError(
                "请选择单库、库集合、文件夹、所选资料或章节中的一个查询范围"
            )
        if content_ids is not None:
            if not content_ids:
                raise ValidationError("请至少选择一份资料")
            if any(not str(value).strip() for value in content_ids):
                raise ValidationError("所选资料范围包含无效资料")
            ids = list(dict.fromkeys(str(value) for value in content_ids))
            rows = list(
                await self.db.execute(
                    select(ContentItem.id, ContentItem.kb_id, ContentItem.merge_status)
                    .join(KnowledgeBase, ContentItem.kb_id == KnowledgeBase.id)
                    .where(
                        ContentItem.id.in_(ids),
                        KnowledgeBase.user_id == user_id,
                    )
                )
            )
            found = {str(row.id): (str(row.kb_id), row.merge_status) for row in rows}
            if set(found) != set(ids):
                raise NotFoundError("所选资料不存在或已失效，请重新选择")
            if any(status != "active" for _, status in found.values()):
                raise ValidationError("所选资料已合并或失效，请重新选择")
            return {
                "kb_ids": sorted({kb for kb, _ in found.values()}),
                "content_ids": sorted(ids),
                "topic_id": None,
                "folder_id": None,
                "include_descendants": False,
            }
        if topic_id:
            node = await TopicService(self.db).owned_node(user_id, topic_id)
            if kb_id and kb_id != str(node.kb_id):
                raise ValidationError("章节不属于当前知识库")
            kb_id = str(node.kb_id)
        if folder_id:
            await self.owned(user_id, folder_id)
            ids = [
                str(value)
                for value in await self.db.scalars(
                    select(KnowledgeBase.id).where(
                        KnowledgeBase.user_id == user_id,
                        KnowledgeBase.folder_id == folder_id,
                    )
                )
            ]
        elif kb_ids is not None:
            ids = list(dict.fromkeys(kb_ids))
            for value in ids:
                await KnowledgeBaseService(self.db).get_kb(user_id, value)
        elif kb_id:
            await KnowledgeBaseService(self.db).get_kb(user_id, kb_id)
            ids = [kb_id]
        else:
            ids = [
                str(value)
                for value in await self.db.scalars(
                    select(KnowledgeBase.id).where(KnowledgeBase.user_id == user_id)
                )
            ]
        return {
            "kb_ids": sorted(ids),
            "topic_id": topic_id,
            "folder_id": folder_id,
            "include_descendants": bool(topic_id),
        }
