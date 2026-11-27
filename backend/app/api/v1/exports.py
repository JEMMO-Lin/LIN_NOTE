from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.database import get_db
from app.core.deps import get_current_user_id
from app.schemas.export import ExportRequest
from app.services.export_service import ExportService

router = APIRouter()


@router.post("")
async def export_knowledge(payload: ExportRequest, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    output = await ExportService(db).archive(user_id, payload)
    def chunks():
        try:
            while chunk := output.read(65536):
                yield chunk
        finally:
            output.close()
    return StreamingResponse(chunks(), media_type="application/zip", headers={"Content-Disposition": 'attachment; filename="knowflow-export.zip"'})
