"""Commit-before-dispatch integration for newly processed material."""
import uuid

from sqlalchemy import update
from app.core.config import settings
from app.core.exceptions import ValidationError
from app.models.knowledge_base import KnowledgeBase
from app.schemas.organization import OrganizationRequest
from app.services.organization_job_service import OrganizationJobService, execute_organization_job, fail_job


async def prepare_classification(db, item, processing_job_id=None):
    metadata = dict(item.metadata_json or {})
    metadata.pop("classification_job_id", None)
    item.metadata_json = metadata
    if not settings.organization_auto_classify:
        return None
    # Acquire the same-KB write lock before any read in a fresh trigger transaction,
    # so concurrent duplicate automatic triggers serialize and observe each other's job.
    await db.execute(
        update(KnowledgeBase)
        .where(KnowledgeBase.id == item.kb_id)
        .values(
            tree_version=KnowledgeBase.tree_version,
            updated_at=KnowledgeBase.updated_at,
        )
        .execution_options(synchronize_session=False)
    )
    kb = await db.get(KnowledgeBase, item.kb_id)
    if kb is None:
        return None
    request = OrganizationRequest(
        kind="classify",
        expected_version=kb.tree_version,
        request_key=f"content-{item.id}-{uuid.uuid4()}",
        content_id=str(item.id),
    )
    try:
        job, created = await OrganizationJobService(db).create(
            str(kb.user_id), str(kb.id), request, automatic=True
        )
    except ValidationError:
        # No tree, material removed or no valid points: never fall back to the whole library.
        return None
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
