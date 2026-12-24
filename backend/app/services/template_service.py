"""总结模板应用服务。"""
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundError, PermissionError, ValidationError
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
        self,
        user_id: str,
        template_id: str | None = None,
        style: str | None = None,
        kb_id: str | None = None,
    ) -> tuple[str, list[dict] | None]:
        """手动模板优先于知识库偏好，再到用户默认模板；显式详略优先于模板默认值。"""
        template = None
        if template_id:
            template = await self.get_template(user_id, template_id)
        else:
            if kb_id:
                from app.services.knowledge_base_service import KnowledgeBaseService

                kb = await KnowledgeBaseService(self.db).get_kb(user_id, kb_id)
                preference = (kb.settings or {}).get("summary_template_id")
                if preference is not None:
                    if not isinstance(preference, str) or not preference.strip():
                        raise ValidationError(
                            "该知识库的偏好总结模板已失效，请在总结模板页重新选择或清除偏好"
                        )
                    try:
                        template = await self.get_template(user_id, preference)
                    except (NotFoundError, PermissionError):
                        raise ValidationError(
                            "该知识库的偏好总结模板已失效，请在总结模板页重新选择或清除偏好"
                        ) from None
            if template is None:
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
            await self._clear_default(user_id, exclude_template_id=template_id)
        for key, value in data.items():
            setattr(item, key, value)
        await self.db.flush()
        await self.db.refresh(item)
        return item

    async def delete_template(self, user_id: str, template_id: str) -> None:
        item = await self.get_template(user_id, template_id)
        await self.db.delete(item)
        await self.db.flush()

    async def _clear_default(
        self, user_id: str, exclude_template_id: str | None = None
    ) -> None:
        statement = update(SummaryTemplate).where(SummaryTemplate.user_id == user_id)
        if exclude_template_id is not None:
            # 保留正在设置为默认的目标行，避免批量 UPDATE 与身份映射中的目标对象状态不一致。
            statement = statement.where(SummaryTemplate.id != exclude_template_id)
        await self.db.execute(statement.values(is_default=False))
