"""总结模板应用服务。"""
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundError, PermissionError
from app.models.summary_template import SummaryTemplate
from app.schemas.summary_template import SummaryTemplateCreate, SummaryTemplateUpdate


class TemplateService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def preview(self, user_id, payload, ai):
        from app.models.content_item import ContentItem
        from app.services.knowledge_base_service import KnowledgeBaseService
        from app.core.exceptions import ValidationError
        item = await self.db.get(ContentItem, payload.content_id)
        if item is None:
            raise NotFoundError("材料不存在")
        await KnowledgeBaseService(self.db).get_kb(user_id, str(item.kb_id))
        if item.merge_status != "active" or not (item.distilled_text or "").strip():
            raise ValidationError("请选择已完成提纯的有效材料")
        result = await ai.summarize(item.distilled_text, payload.default_style, [field.model_dump() for field in payload.fields])
        if not isinstance(result, dict) or any(field.required and not result.get(field.name) for field in payload.fields):
            raise ValidationError("模型未返回必填字段，请调整模板或重试")
        return {"result": result, "content_title": item.title, "saved_to_material": False, "configuration_source": getattr(ai.llm, "source", "unknown"), "configuration_label": getattr(ai.llm, "configuration_label", None)}

    async def resolve_processing_options(
        self, user_id: str, template_id: str | None = None, style: str | None = None
    ) -> tuple[str, list[dict] | None]:
        """显式模板优先，否则使用用户默认模板；显式详略优先于模板默认值。"""
        if template_id:
            template = await self.get_template(user_id, template_id)
        else:
            template = await self.db.scalar(select(SummaryTemplate).where(
                SummaryTemplate.user_id == user_id, SummaryTemplate.is_default.is_(True)
            ))
        return (
            style or (template.default_style if template else "medium"),
            template.fields if template else None,
        )

    async def list_templates(self, user_id: str) -> list[SummaryTemplate]:
        result = await self.db.execute(
            select(SummaryTemplate)
            .where(SummaryTemplate.user_id == user_id)
            .order_by(SummaryTemplate.is_default.desc(), SummaryTemplate.created_at.desc())
        )
        return list(result.scalars().all())

    async def get_template(self, user_id: str, template_id: str) -> SummaryTemplate:
        item = await self.db.get(SummaryTemplate, template_id)
        if item is None:
            raise NotFoundError("总结模板不存在")
        if str(item.user_id) != user_id:
            raise PermissionError("无权访问该总结模板")
        return item

    async def create_template(
        self, user_id: str, payload: SummaryTemplateCreate
    ) -> SummaryTemplate:
        data = payload.model_dump()
        data["fields"] = [field.model_dump() for field in payload.fields]
        if payload.is_default:
            await self._clear_default(user_id)
        item = SummaryTemplate(user_id=user_id, **data)
        self.db.add(item)
        await self.db.flush()
        return item

    async def update_template(
        self, user_id: str, template_id: str, payload: SummaryTemplateUpdate
    ) -> SummaryTemplate:
        item = await self.get_template(user_id, template_id)
        data = payload.model_dump(exclude_unset=True)
        if "fields" in data and data["fields"] is not None:
            data["fields"] = [
                field.model_dump() if hasattr(field, "model_dump") else field
                for field in data["fields"]
            ]
        if data.get("is_default"):
            await self._clear_default(user_id)
        for key, value in data.items():
            setattr(item, key, value)
        await self.db.flush()
        await self.db.refresh(item)
        return item

    async def delete_template(self, user_id: str, template_id: str) -> None:
        item = await self.get_template(user_id, template_id)
        await self.db.delete(item)
        await self.db.flush()

    async def _clear_default(self, user_id: str) -> None:
        await self.db.execute(
            update(SummaryTemplate)
            .where(SummaryTemplate.user_id == user_id)
            .values(is_default=False)
        )
