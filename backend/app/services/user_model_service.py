"""Owned model configuration and request-local routing. No credential cache."""

from urllib.parse import urlsplit
from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import select, update
from app.core.config import settings
from app.core.exceptions import AppException, NotFoundError, ValidationError
from app.models.user import User
from app.models.user_model_config import UserModelConfig

DEFAULT_URLS = {
    "openai": "https://api.openai.com/v1",
    "anthropic": "https://api.anthropic.com",
    "deepseek": "https://api.deepseek.com/v1",
    "moonshot": "https://api.moonshot.cn/v1",
    "qwen": "https://dashscope.aliyuncs.com/compatible-mode/v1",
}


def cipher():
    try:
        if not settings.user_model_master_key:
            raise ValueError()
        return Fernet(settings.user_model_master_key.encode())
    except ValueError:
        raise ValidationError(
            "部署方需配置有效 USER_MODEL_MASTER_KEY，当前禁止保存用户密钥"
        ) from None


def key_storage_available():
    try:
        cipher()
        return True
    except AppException:
        return False


async def validate_model_url(base_url):
    try:
        parts = urlsplit(base_url)
        parts.port
    except ValueError:
        raise ValidationError("模型服务地址或端口格式不正确") from None
    if (
        parts.scheme not in {"https", "http"}
        or not parts.hostname
        or parts.username
        or parts.password
        or parts.query
        or parts.fragment
    ):
        raise ValidationError("模型地址需为不含凭据、查询参数的 HTTP(S) 地址")
    if base_url.rstrip("/") in [
        url.rstrip("/") for url in settings.trusted_model_base_urls
    ]:
        return
    if settings.is_production and parts.scheme != "https":
        raise ValidationError("生产环境模型地址需使用 HTTPS")
    from app.infrastructure.parsers.jina_url_parser import JinaURLParser

    await JinaURLParser._ensure_public_url(base_url)


class UserModelConfigService:
    def __init__(self, db):
        self.db = db

    async def owned(self, user_id, config_id):
        row = await self.db.get(UserModelConfig, config_id)
        if row is None or str(row.user_id) != str(user_id):
            raise NotFoundError("模型配置不存在")
        return row

    @staticmethod
    def public(row):
        return {
            "id": str(row.id),
            "name": row.name,
            "provider": row.provider,
            "model": row.model,
            "base_url": row.base_url,
            "enabled": row.enabled,
            "version": row.version,
            "has_key": bool(row.encrypted_key),
            "key_hint": row.key_hint if row.encrypted_key else "",
        }

    async def list(self, user_id):
        user = await self.db.get(User, user_id)
        rows = await self.db.scalars(
            select(UserModelConfig)
            .where(UserModelConfig.user_id == user_id)
            .order_by(UserModelConfig.created_at)
        )
        return {
            "configs": [self.public(row) for row in rows],
            "selected": user.settings.get("model_source", "none"),
            "key_storage_available": key_storage_available(),
        }

    async def select(self, user_id, config_id):
        if config_id not in {"deployment", "none"}:
            row = await self.owned(user_id, config_id)
            if not row.enabled or not row.encrypted_key:
                raise ValidationError("该模型配置未启用或没有密钥")
        user = await self.db.get(User, user_id)
        user.settings = {**user.settings, "model_source": config_id}
        await self.db.flush()

    async def save(self, user_id, payload, config_id=None):
        row = (
            await self.owned(user_id, config_id)
            if config_id
            else UserModelConfig(user_id=user_id)
        )
        base_url = (payload.base_url or DEFAULT_URLS.get(payload.provider, "")).rstrip(
            "/"
        )
        await validate_model_url(base_url)
        key = payload.api_key.get_secret_value().strip()
        if config_id:
            saved_url = (row.base_url or "").rstrip("/")
            if (
                not key
                and row.encrypted_key
                and (row.provider != payload.provider or saved_url != base_url)
            ):
                raise ValidationError(
                    "更换供应商或服务地址后需重新填写 API Key，已保存的密钥不会用于新供应商或新地址"
                )
            result = await self.db.execute(
                update(UserModelConfig)
                .where(
                    UserModelConfig.id == config_id,
                    UserModelConfig.version == payload.expected_version,
                )
                .values(version=payload.expected_version + 1)
            )
            if result.rowcount != 1:
                raise AppException("VERSION_CONFLICT", "模型配置已更新，请刷新", 409)
        elif not key:
            raise ValidationError("新增模型配置需要填写密钥")
        if key:
            row.encrypted_key = cipher().encrypt(key.encode()).decode()
            row.key_hint = "••••" + (key[-4:] if len(key) > 8 else "")
        for field in ("name", "provider", "model", "enabled"):
            setattr(row, field, getattr(payload, field))
        row.base_url = base_url
        self.db.add(row)
        await self.db.flush()
        if payload.set_default:
            await self.select(user_id, str(row.id))
        await self.db.refresh(row)
        return row

    async def delete_key(self, user_id, config_id):
        row = await self.owned(user_id, config_id)
        row.encrypted_key, row.key_hint, row.enabled = None, "", False
        row.version += 1
        await self.db.flush()

    async def delete(self, user_id, config_id):
        row = await self.owned(user_id, config_id)
        user = await self.db.get(User, user_id)
        if user.settings.get("model_source") == config_id:
            await self.select(user_id, "none")
        await self.db.delete(row)
        await self.db.flush()


class UserLLMRouter:
    def __init__(self, user_id, source, selected_only=True):
        self.user_id, self.source = user_id, source
        self.selected_only = selected_only
        self.configuration_label = None

    async def complete(self, prompt, task_type, system_prompt=None, **kwargs):
        # Resolve on every call, so revoked keys and deleted configs cannot survive in a client cache.
        from app.core.database import async_session_factory
        from app.infrastructure.llm.providers.openai_provider import (
            OpenAICompatibleProvider,
        )
        from app.infrastructure.llm.providers.anthropic_provider import (
            AnthropicProvider,
        )

        async with async_session_factory() as db:
            user = await db.get(User, self.user_id)
            source = (
                (
                    user.settings.get("model_source", "none")
                    if self.selected_only
                    else self.source
                )
                if user
                else "none"
            )
            if source != self.source or source == "none":
                raise ValidationError(
                    "请在设置中选择个人模型或明确使用部署默认；配置变化后请重新发起任务"
                )
            if source == "deployment":
                from app.infrastructure.llm.router import get_llm_router

                response = await get_llm_router().complete(
                    prompt, task_type, system_prompt=system_prompt, **kwargs
                )
                self.configuration_label = f"部署默认 / {response.model}"
                return response
            row = await UserModelConfigService(db).owned(self.user_id, source)
            if not row.enabled or not row.encrypted_key:
                raise ValidationError("个人模型已禁用或密钥已删除")
            try:
                key = cipher().decrypt(row.encrypted_key.encode()).decode()
            except InvalidToken:
                raise ValidationError(
                    "用户模型密钥无法解密，请联系管理员检查主密钥或更换个人密钥"
                ) from None
            await validate_model_url(row.base_url)
            provider = (
                AnthropicProvider(key, row.base_url)
                if row.provider == "anthropic"
                else OpenAICompatibleProvider(row.provider, row.base_url, key)
            )
            model = row.model
            self.configuration_label = f"{row.name} / {row.provider} / {model}"
        messages = (
            [{"role": "system", "content": system_prompt}] if system_prompt else []
        ) + [{"role": "user", "content": prompt}]
        try:
            return await provider.chat_completion(
                model, messages, max_tokens=4096, **kwargs
            )
        except Exception:
            raise AppException(
                "LLM_ERROR",
                "个人模型调用失败，请检查密钥、地址和模型；未使用部署付费配置",
                502,
            ) from None

    async def embed(self, text):
        from app.infrastructure.llm.router import get_deployment_embedding_router

        return await get_deployment_embedding_router().embed(text)


async def get_user_llm_router(db, user_id):
    user = await db.get(User, user_id)
    return UserLLMRouter(str(user_id), user.settings.get("model_source", "none"))


async def get_content_llm_router(db, content_id):
    from app.models.content_item import ContentItem
    from app.models.knowledge_base import KnowledgeBase

    item = await db.get(ContentItem, content_id)
    if item is None:
        raise NotFoundError("材料不存在")
    kb = await db.get(KnowledgeBase, item.kb_id)
    return await get_user_llm_router(db, kb.user_id)


async def test_user_model(db, user_id, config_id):
    from app.services.interfaces.llm_router import TaskType

    row = await UserModelConfigService(db).owned(user_id, config_id)
    await db.commit()
    response = await UserLLMRouter(user_id, config_id, selected_only=False).complete(
        "Reply with OK.", TaskType.ANSWER
    )
    return {"provider": row.provider, "model": response.model, "connected": True}


async def test_draft_model(db, user_id, payload):
    """Test an explicit provider/key input without saving or changing selection.

    A saved key is reused only when the owned config still matches both provider
    and normalized address; otherwise a fresh key is required. Secrets are never
    returned or included in errors.
    """
    from app.infrastructure.llm.providers.anthropic_provider import AnthropicProvider
    from app.infrastructure.llm.providers.openai_provider import (
        OpenAICompatibleProvider,
    )

    base_url = (payload.base_url or DEFAULT_URLS.get(payload.provider, "")).rstrip("/")
    await validate_model_url(base_url)
    supplied_key = payload.api_key.get_secret_value().strip()
    key = supplied_key
    used_saved_key = False
    if not key:
        if not payload.config_id:
            raise ValidationError("请输入 API Key 后再测试")
        row = await UserModelConfigService(db).owned(user_id, payload.config_id)
        saved_url = (row.base_url or "").rstrip("/")
        if row.provider != payload.provider or saved_url != base_url:
            raise ValidationError(
                "更换供应商或服务地址后需重新填写 API Key 进行测试，不能复用已保存密钥"
            )
        if not row.encrypted_key:
            raise ValidationError("该配置没有已保存密钥，请填写 API Key 后再测试")
        try:
            key = cipher().decrypt(row.encrypted_key.encode()).decode()
        except InvalidToken:
            raise ValidationError(
                "用户模型密钥无法解密，请检查主密钥或重新填写密钥"
            ) from None
        used_saved_key = True
    provider = (
        AnthropicProvider(key, base_url)
        if payload.provider == "anthropic"
        else OpenAICompatibleProvider(payload.provider, base_url, key)
    )
    try:
        response = await provider.chat_completion(
            payload.model,
            [{"role": "user", "content": "Reply with OK."}],
            max_tokens=16,
        )
    except Exception:
        raise AppException(
            "LLM_ERROR",
            "模型连接测试失败，请检查供应商、密钥、服务地址和模型；输入内容已保留，未使用部署付费模型。",
            502,
        ) from None
    return {
        "provider": payload.provider,
        "model": response.model or payload.model,
        "connected": True,
        "used_saved_key": used_saved_key,
    }
