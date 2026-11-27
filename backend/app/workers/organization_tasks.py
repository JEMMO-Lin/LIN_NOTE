"""Queue adapter only; HTTP and Celery use the same organization service."""
from app.services.organization_job_service import execute_organization_job
from app.workers.celery_app import celery_app
from app.workers.runtime import run_in_worker


@celery_app.task(name="knowflow.organization")
def process_organization_job(job_id: str):
    run_in_worker(execute_organization_job(job_id))
