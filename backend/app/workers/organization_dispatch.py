"""Commit-before-dispatch integration for newly processed material."""
import uuid
from sqlalchemy import select
from app.core.config import settings
from app.models.knowledge_base import KnowledgeBase
from app.models.knowledge_point import KnowledgePoint
from app.models.organization import TopicNode
from app.schemas.organization import OrganizationRequest
from app.services.organization_job_service import OrganizationJobService, execute_organization_job, fail_job


async def prepare_classification(db, item, processing_job_id=None):
    metadata = dict(item.metadata_json or {})
    metadata.pop("classification_job_id", None)
    item.metadata_json = metadata
    if not settings.organization_auto_classify:
        return None
    kb = await db.get(KnowledgeBase, item.kb_id)
    peer_ids = select(KnowledgeBase.id).where(KnowledgeBase.user_id == kb.user_id, KnowledgeBase.folder_id == kb.folder_id) if kb.folder_id else [item.kb_id]
    has_tree = await db.scalar(select(TopicNode.id).where(TopicNode.kb_id.in_(peer_ids)).limit(1))
    has_points = await db.scalar(select(KnowledgePoint.id).where(
        KnowledgePoint.content_id == item.id, KnowledgePoint.archived.is_(False),
    ).limit(1))
    if not has_tree or not has_points:
        return None
    kb = await db.get(KnowledgeBase, item.kb_id)
    request = OrganizationRequest(kind="classify", expected_version=kb.tree_version,
        request_key=f"content-{item.id}-{processing_job_id or uuid.uuid4()}", content_id=str(item.id))
    job, created = await OrganizationJobService(db).create(str(kb.user_id), str(kb.id), request, automatic=True)
    item.metadata_json = {**metadata, "classification_job_id": str(job.id)}
    await db.flush()
    return str(job.id) if created else None


async def dispatch_classification(job_id):
    if not job_id:
        return
    if settings.organization_task_backend == "background":
        await execute_organization_job(job_id)
    else:
        from app.workers.organization_tasks import process_organization_job
        try:
            process_organization_job.apply_async(args=[job_id], retry=False)
        except Exception:
            await fail_job(job_id, "分类任务队列不可用，未完成入队。请检查 Celery/Redis 后重试。")
