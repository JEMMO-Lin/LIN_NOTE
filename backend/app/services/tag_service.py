"""User-scoped canonical tags and explicit synonym aliases."""
from sqlalchemy import select
from app.core.exceptions import NotFoundError, ValidationError
from app.models.organization import KnowledgeTag, TagAlias
from app.services.point_reconciliation_service import normalize_label


class TagService:
    def __init__(self, db):
        self.db = db

    async def list(self, user_id):
        tags = list(await self.db.scalars(select(KnowledgeTag).where(KnowledgeTag.user_id == user_id).order_by(KnowledgeTag.name)))
        aliases = list(await self.db.scalars(select(TagAlias).where(TagAlias.user_id == user_id)))
        return [{"id": str(tag.id), "name": tag.name, "aliases": [alias.normalized_name for alias in aliases if alias.tag_id == tag.id]} for tag in tags]

    async def add_alias(self, user_id, tag_id, alias):
        tag = await self.db.get(KnowledgeTag, tag_id)
        if tag is None or str(tag.user_id) != user_id:
            raise NotFoundError("标签不存在")
        normalized = normalize_label(alias)
        if not normalized or len(normalized) > 50:
            raise ValidationError("别名需为 1–50 个字符")
        existing_tag = await self.db.scalar(select(KnowledgeTag).where(
            KnowledgeTag.user_id == user_id, KnowledgeTag.normalized_name == normalized,
        ))
        if existing_tag:
            if existing_tag.id != tag.id:
                raise ValidationError("别名已是其他规范标签，请先确认标签含义")
            return
        existing = await self.db.scalar(select(TagAlias).where(TagAlias.user_id == user_id, TagAlias.normalized_name == normalized))
        if existing:
            if existing.tag_id != tag.id:
                raise ValidationError("该别名已关联其他标签")
            return
        self.db.add(TagAlias(user_id=user_id, tag_id=tag_id, normalized_name=normalized))
        await self.db.flush()
