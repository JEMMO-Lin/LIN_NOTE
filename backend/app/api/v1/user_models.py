from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.database import get_db
from app.core.deps import get_current_user_id
from app.schemas.common import DataResponse
from app.schemas.user_model import (
    ModelConfigCreate,
    ModelConfigTest,
    ModelConfigUpdate,
    ModelSelection,
)
from app.services.user_model_service import UserModelConfigService, UserLLMRouter
from app.services.interfaces.llm_router import TaskType

router = APIRouter()


@router.get("")
async def list_configs(
    user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)
):
    return DataResponse(data=await UserModelConfigService(db).list(user_id))


@router.post("")
async def create_config(
    payload: ModelConfigCreate,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    service = UserModelConfigService(db)
    return DataResponse(data=service.public(await service.save(user_id, payload)))


@router.post("/selection")
async def select_config(
    payload: ModelSelection,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    await UserModelConfigService(db).select(user_id, payload.config_id)
    return DataResponse(message="模型来源已更新")


@router.patch("/{config_id}")
async def update_config(
    config_id: str,
    payload: ModelConfigUpdate,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    service = UserModelConfigService(db)
    return DataResponse(
        data=service.public(await service.save(user_id, payload, config_id))
    )


@router.delete("/{config_id}/key")
async def delete_key(
    config_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    await UserModelConfigService(db).delete_key(user_id, config_id)
    return DataResponse(message="密钥已删除，该配置已禁用")


@router.delete("/{config_id}")
async def delete_config(
    config_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    await UserModelConfigService(db).delete(user_id, config_id)
    return DataResponse(message="配置已删除")


@router.post("/test")
async def test_draft_config(
    payload: ModelConfigTest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    # Test an explicit unsaved input without persisting a config or changing selection.
    from app.services.user_model_service import test_draft_model

    return DataResponse(data=await test_draft_model(db, user_id, payload))


@router.post("/{config_id}/test")
async def test_config(
    config_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    # Test an owned configuration without changing the user's default selection.
    from app.services.user_model_service import test_user_model

    return DataResponse(data=await test_user_model(db, user_id, config_id))
