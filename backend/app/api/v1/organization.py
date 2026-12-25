"""Read-only tree queries and explicit versioned organization commands."""
from fastapi import APIRouter, BackgroundTasks, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.config import settings
from app.core.deps import get_current_user_id
from app.models.organization import OrganizationJob, TopicPointLink
from app.models.knowledge_point import KnowledgePoint
from app.models.knowledge_base import KnowledgeBase
from app.schemas.knowledge_point import KnowledgePointOut
from app.schemas.common import DataResponse
from app.schemas.organization import OrganizationRequest, PointPlacement, TopicCreate, TopicMerge, TopicOut, TopicUpdate
from app.schemas.organization import TagAliasCreate
from app.services.tag_service import TagService
from app.services.knowledge_base_service import KnowledgeBaseService
from app.services.topic_service import TopicService
from app.services.organization_job_service import OrganizationJobService, execute_organization_job, fail_job, job_data

router = APIRouter()


@router.get("/tags", response_model=DataResponse)
async def list_tags(user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    return DataResponse(data=await TagService(db).list(user_id))


@router.post("/tags/{tag_id}/aliases", response_model=DataResponse)
async def add_tag_alias(tag_id: str, payload: TagAliasCreate, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    await TagService(db).add_alias(user_id, tag_id, payload.name)
    return DataResponse(message="标签别名已保存，后续提取与编辑会复用规范标签")


@router.get("/kb/{kb_id}/review", response_model=DataResponse[list[KnowledgePointOut]])
async def review_points(kb_id: str, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    await KnowledgeBaseService(db).get_kb(user_id, kb_id)
    rows = await db.scalars(select(KnowledgePoint).where(
        KnowledgePoint.kb_id == kb_id, KnowledgePoint.archived.is_(True),
        (KnowledgePoint.manual_edited.is_(True)) | KnowledgePoint.id.in_(select(TopicPointLink.point_id).where(TopicPointLink.status == "review")),
    ).order_by(KnowledgePoint.updated_at.desc()))
    return DataResponse(data=[KnowledgePointOut.model_validate(row) for row in rows])


@router.post("/kb/{kb_id}/jobs", response_model=DataResponse)
async def create_job(kb_id: str, payload: OrganizationRequest, background_tasks: BackgroundTasks,
                     user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    job, created = await OrganizationJobService(db).create(user_id, kb_id, payload)
    await db.commit()
    if created:
        if settings.organization_task_backend == "background":
            background_tasks.add_task(execute_organization_job, str(job.id))
        else:
            from app.workers.organization_tasks import process_organization_job
            try:
                process_organization_job.apply_async(args=[str(job.id)], retry=False)
            except Exception:
                await fail_job(str(job.id), "任务队列不可用，未成功入队。请启动 Celery/Redis 或显式配置本地 background 模式后重试。")
                await db.refresh(job)
    return DataResponse(data=job_data(job))


@router.get("/kb/{kb_id}/jobs", response_model=DataResponse)
async def list_jobs(kb_id: str, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    await KnowledgeBaseService(db).get_kb(user_id, kb_id)
    jobs = await db.scalars(select(OrganizationJob).where(OrganizationJob.kb_id == kb_id).order_by(OrganizationJob.created_at.desc()).limit(20))
    return DataResponse(data=[job_data(job) for job in jobs])


@router.get("/jobs/{job_id}", response_model=DataResponse)
async def read_job(job_id: str, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    return DataResponse(data=job_data(await OrganizationJobService(db).owned(user_id, job_id)))


@router.post("/jobs/{job_id}/cancel", response_model=DataResponse)
async def cancel_job(job_id: str, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    return DataResponse(data=job_data(await OrganizationJobService(db).cancel(user_id, job_id)))


@router.post("/jobs/{job_id}/accept", response_model=DataResponse)
async def accept_job(job_id: str, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    return DataResponse(data=job_data(await OrganizationJobService(db).publish(user_id, job_id)))


@router.post("/jobs/{job_id}/reject", response_model=DataResponse)
async def reject_job(job_id: str, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    job = await OrganizationJobService(db).owned(user_id, job_id)
    if job.status == "succeeded" and not job.scope.get("applied"):
        job.scope = {**job.scope, "rejected": True}
    return DataResponse(data=job_data(job))


@router.get("/kb/{kb_id}/tree", response_model=DataResponse)
async def read_tree(kb_id: str, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    service = TopicService(db)
    kb = await KnowledgeBaseService(db).get_kb(user_id, kb_id)
    nodes = await service.nodes(user_id, kb_id)
    links = list(await db.scalars(select(TopicPointLink).join(KnowledgePoint, TopicPointLink.point_id == KnowledgePoint.id).join(KnowledgeBase, KnowledgePoint.kb_id == KnowledgeBase.id).where(KnowledgeBase.user_id == user_id, TopicPointLink.topic_id.in_([node.id for node in nodes]))))
    summary_states = await service.latest_summary_states(user_id, kb_id, nodes)
    data = {
        "version": kb.tree_version,
        "nodes": [TopicOut.model_validate(node).model_dump(mode="json") for node in nodes],
        "placements": [{"id": str(link.id), "point_id": str(link.point_id), "topic_id": str(link.topic_id),
                        "is_primary": link.is_primary, "origin": link.origin, "status": link.status,
                        "confidence": link.confidence, "reason": link.reason} for link in links],
    }
    if summary_states:
        data["summary_states"] = summary_states
    return DataResponse(data=data)


@router.post("/kb/{kb_id}/topics", response_model=DataResponse[TopicOut])
async def create_topic(kb_id: str, payload: TopicCreate, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    node = await TopicService(db).create(user_id, kb_id, payload)
    return DataResponse(data=TopicOut.model_validate(node))


@router.patch("/topics/{node_id}", response_model=DataResponse[TopicOut])
async def edit_topic(node_id: str, payload: TopicUpdate, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    node = await TopicService(db).edit(user_id, node_id, payload)
    return DataResponse(data=TopicOut.model_validate(node))


@router.get("/topics/{node_id}/impact", response_model=DataResponse)
async def topic_impact(node_id: str, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    return DataResponse(data=await TopicService(db).impact(user_id, node_id))


@router.get("/topics/{node_id}/summaries", response_model=DataResponse)
async def summary_history(node_id: str, page: int = Query(default=1, ge=1), user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    return DataResponse(data=await TopicService(db).summary_history(user_id, node_id, page))


@router.get("/topics/{node_id}", response_model=DataResponse)
async def topic_detail(node_id: str, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    return DataResponse(data=await TopicService(db).detail(user_id, node_id))


@router.delete("/topics/{node_id}", response_model=DataResponse)
async def delete_topic(node_id: str, expected_version: int = Query(ge=0), user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    await TopicService(db).delete(user_id, node_id, expected_version)
    return DataResponse(message="章节已删除，材料与知识点已保留")


@router.post("/topics/{node_id}/merge", response_model=DataResponse)
async def merge_topic(node_id: str, payload: TopicMerge, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    await TopicService(db).redirect(user_id, node_id, payload.target_id, payload.expected_version)
    return DataResponse(message="章节已合并")


@router.post("/points/{point_id}/placement", response_model=DataResponse)
async def place_point(point_id: str, payload: PointPlacement, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    await TopicService(db).place(user_id, point_id, payload.topic_id, payload.is_primary, payload.expected_version, payload.expected_target_version)
    return DataResponse(message="知识点位置已更新")
