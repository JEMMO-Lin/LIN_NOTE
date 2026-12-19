"""知识点、知识树与知识问答路由。"""
from fastapi import APIRouter, BackgroundTasks, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import get_current_user_id
from app.infrastructure.llm.prompt_manager import get_prompt_manager
from app.services.user_model_service import get_user_llm_router
from app.infrastructure.vector_store.hybrid_search import HybridSearchService
from app.schemas.common import DataResponse, PaginatedResponse
from app.schemas.knowledge_point import (
    AskRequest,
    AskResponse,
    KnowledgePointOut,
    KnowledgePointUpdate,
    KnowledgeTreeOut,
    SearchResult,
)
from app.services.ai_service import AIService
from app.services.knowledge_service import KnowledgeService
from app.services.search_service import SearchService

router = APIRouter()


async def _service(db: AsyncSession, with_ai: bool = False, user_id=None, topic_id=None, kb_ids=None, folder_id=None, content_ids=None) -> KnowledgeService:
    if not with_ai:
        return KnowledgeService(db)
    llm = await get_user_llm_router(db, user_id)
    return KnowledgeService(
        db,
        ai_service=AIService(llm_router=llm, prompt_manager=get_prompt_manager()),
        search_service=SearchService(HybridSearchService(llm_router=llm, db=db, user_id=user_id, topic_id=topic_id, kb_ids=kb_ids, folder_id=folder_id, content_ids=content_ids)),
    )


@router.get("", response_model=PaginatedResponse[KnowledgePointOut])
async def list_points(
    kb_id: str,
    content_id: str | None = None,
    category: str | None = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    items = await (await _service(db, user_id=user_id)).list_points(user_id, kb_id, content_id, category)
    return PaginatedResponse(
        data=[KnowledgePointOut.model_validate(item) for item in items],
        total=len(items),
        page_size=max(len(items), 1),
    )


@router.post("/ask", response_model=DataResponse[AskResponse])
async def ask_knowledge(
    payload: AskRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    result = await (await _service(db, with_ai=True, user_id=user_id, topic_id=payload.topic_id, kb_ids=payload.kb_ids, folder_id=payload.folder_id, content_ids=payload.content_ids)).answer_with_meta(
        user_id, payload.question, payload.kb_id, payload.top_k, topic_id=payload.topic_id, kb_ids=payload.kb_ids, folder_id=payload.folder_id, content_ids=payload.content_ids,
    )
    sources = [
        SearchResult(
            point_id=hit.point_id,
            title=hit.title,
            content=hit.content,
            score=hit.score,
            content_id=hit.content_id,
            kb_id=hit.kb_id,
            content_title=hit.content_title,
        )
        for hit in result.hits
    ]
    return DataResponse(
        data=AskResponse(
            answer=result.answer,
            sources=sources,
            answer_source=result.answer_source,
            answer_degraded=result.answer_degraded,
            wiki_hit=result.wiki_hit,
            ask_count=result.ask_count,
            wiki_entry_id=result.wiki_entry_id,
            wiki_created=result.wiki_created,
        )
    )


@router.get("/tree/{kb_id}", response_model=DataResponse[KnowledgeTreeOut])
async def get_knowledge_tree(
    kb_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    tree = await (await _service(db, user_id=user_id)).build_tree(user_id, kb_id)
    return DataResponse(data=KnowledgeTreeOut(**tree))


@router.get("/{point_id}", response_model=DataResponse[KnowledgePointOut])
async def get_point(
    point_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    point = await (await _service(db, user_id=user_id)).get_point(user_id, point_id)
    return DataResponse(data=KnowledgePointOut.model_validate(point))


@router.patch("/{point_id}", response_model=DataResponse[KnowledgePointOut])
async def update_point(
    point_id: str,
    payload: KnowledgePointUpdate,
    background_tasks: BackgroundTasks,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    point = await (await _service(db, user_id=user_id)).update_point(user_id, point_id, payload)
    response = KnowledgePointOut.model_validate(point)
    await db.commit()
    from app.workers.index_maintenance import sync_materials
    background_tasks.add_task(sync_materials, [str(point.content_id)])
    return DataResponse(data=response)


@router.delete("/{point_id}", response_model=DataResponse)
async def delete_point(
    point_id: str,
    background_tasks: BackgroundTasks,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    service = await _service(db, user_id=user_id)
    point = await service.get_point(user_id, point_id)
    content_id = str(point.content_id)
    await service.delete_point(user_id, point_id)
    await db.commit()
    from app.workers.index_maintenance import sync_materials
    background_tasks.add_task(sync_materials, [content_id])
    return DataResponse(message="知识点已删除")
