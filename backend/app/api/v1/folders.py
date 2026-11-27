from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.database import get_db
from app.core.deps import get_current_user_id
from app.schemas.common import DataResponse
from app.schemas.folder import FolderCreate, FolderUpdate
from app.services.folder_service import FolderService

router = APIRouter()


@router.get("")
async def list_folders(
    user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)
):
    return DataResponse(data=await FolderService(db).list(user_id))


@router.post("")
async def create_folder(
    payload: FolderCreate,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    service = FolderService(db)
    return DataResponse(data=service.public(await service.create(user_id, payload)))


@router.patch("/{folder_id}")
async def edit_folder(
    folder_id: str,
    payload: FolderUpdate,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    service = FolderService(db)
    return DataResponse(
        data=service.public(await service.edit(user_id, folder_id, payload))
    )


@router.delete("/{folder_id}")
async def delete_folder(
    folder_id: str,
    expected_version: int = Query(ge=0),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    await FolderService(db).delete(user_id, folder_id, expected_version)
    return DataResponse(message="文件夹已删除，知识库已移到未分组")
