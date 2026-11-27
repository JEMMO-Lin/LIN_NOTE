"""FastAPI 公共依赖

提供当前用户、数据库会话等通用依赖注入。
"""
from typing import Optional
from uuid import UUID

from fastapi import Depends, Header
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.exceptions import AuthError
from app.core.security import decode_token
from app.models.user import User


async def get_current_user_id(
    authorization: Optional[str] = Header(None),
    db: AsyncSession = Depends(get_db),
) -> str:
    """从 Authorization 头解析当前用户 ID

    格式：Bearer <token>
    """
    if not authorization or not authorization.startswith("Bearer "):
        raise AuthError("缺少认证令牌")
    token = authorization.removeprefix("Bearer ").strip()
    payload = decode_token(token)
    if payload is None:
        raise AuthError("无效或过期的令牌")
    try:
        user_id = str(UUID(payload["sub"]))
    except (KeyError, ValueError, TypeError):
        raise AuthError("无效的用户标识")
    user = await db.get(User, user_id)
    if user is None or not user.is_active:
        raise AuthError("账户不存在或已被禁用")
    if payload.get("ver", 0) != user.token_version:
        raise AuthError("密码已变更，请重新登录")
    return user_id


async def get_current_user_with_db(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """组合依赖：当前用户 + 数据库会话"""
    return {"user_id": user_id, "db": db}


async def get_current_llm_router(user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    from app.services.user_model_service import get_user_llm_router
    return await get_user_llm_router(db, user_id)
