"""Queue adapter only; HTTP and Celery use the same organization service."""
import asyncio

from app.core.database import engine
from app.services.organization_job_service import execute_organization_job
from app.workers.celery_app import celery_app


@celery_app.task(name="knowflow.organization")
def process_organization_job(job_id: str):
    async def run():
        try:
            await execute_organization_job(job_id)
        finally:
            await engine.dispose()
    asyncio.run(run())
