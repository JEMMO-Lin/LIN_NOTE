"""Celery 应用配置

负责内容向量化、AI 总结等耗时异步任务的调度。
"""
from celery import Celery

from app.core.config import settings

celery_app = Celery(
    "knowflow",
    broker=settings.celery_broker_url,
    backend=settings.celery_result_backend,
)

celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    timezone="Asia/Shanghai",
    enable_utc=True,
    task_track_started=True,
    task_acks_late=True,
    worker_prefetch_multiplier=1,
)

# 自动发现任务
celery_app.autodiscover_tasks(["app.workers"])
celery_app.conf.imports = ("app.workers.tasks", "app.workers.organization_tasks")
