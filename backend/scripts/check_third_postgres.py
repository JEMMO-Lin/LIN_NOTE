"""Exercise third-batch domain rules inside one rolled-back disposable PG transaction."""

import asyncio
from pathlib import Path
import sys
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy.engine import make_url
from app.core.config import settings
from app.core.database import async_session_factory, engine
from app.models.user import User
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from app.schemas.folder import FolderCreate
from app.schemas.knowledge_base import KnowledgeBaseCreate
from app.schemas.organization import TopicCreate
from app.services.folder_service import FolderService
from app.services.knowledge_base_service import KnowledgeBaseService
from app.services.topic_service import TopicService
from app.infrastructure.vector_store.hybrid_search import HybridSearchService


async def main():
    url = make_url(settings.database_url)
    if url.get_backend_name() != "postgresql" or url.database != "knowflow_test":
        raise RuntimeError(
            "Only the dedicated knowflow_test PostgreSQL database is accepted"
        )
    try:
        async with async_session_factory() as db:
            user = User(
                username=f"pg-{uuid.uuid4()}",
                email=f"{uuid.uuid4()}@example.com",
                hashed_password="test-only",
            )
            db.add(user)
            await db.flush()
            uid = str(user.id)
            folders = FolderService(db)
            folder = await folders.create(uid, FolderCreate(name="Disposable folder"))
            assert folder.auto_classify is False
            libraries = KnowledgeBaseService(db)
            source = await libraries.create_kb(
                uid, KnowledgeBaseCreate(name="Source", folder_id=str(folder.id))
            )
            target = await libraries.create_kb(
                uid, KnowledgeBaseCreate(name="Target", folder_id=str(folder.id))
            )
            topics = TopicService(db)
            node = await topics.create(
                uid, str(target.id), TopicCreate(name="Colors", expected_version=0)
            )
            item = ContentItem(
                kb_id=source.id,
                title="Evidence",
                source_type="text",
                status="processed",
                original_text="Raw evidence",
                distilled_text="Color knowledge",
            )
            db.add(item)
            await db.flush()
            point = KnowledgePoint(
                kb_id=source.id,
                content_id=item.id,
                title="Color theory",
                content="Complementary colors",
            )
            db.add(point)
            await db.flush()
            await topics.place(uid, str(point.id), str(node.id), False, 0, 1)
            hits = await HybridSearchService(
                llm_router=None, db=db, user_id=uid
            ).search("color", str(target.id), mode="keyword")
            assert len(hits) == 1 and hits[0].kb_id == str(source.id)
            await folders.delete(uid, str(folder.id), 0)
            await db.refresh(source)
            await db.refresh(target)
            assert source.folder_id is None and target.folder_id is None
            assert len((await topics.detail(uid, str(node.id)))["points"]) == 1
            await libraries.delete_kb(uid, str(source.id))
            assert (await topics.detail(uid, str(node.id)))["points"] == []
            await db.rollback()
        print(
            "PostgreSQL folder preservation, authorized cross-library retrieval and source deletion passed; fixtures rolled back"
        )
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
    from sqlalchemy import func, select
    from app.models.knowledge_base import KnowledgeBase
    from app.workers.runtime import run_in_worker, close_worker_loop

    async def worker_query():
        async with async_session_factory() as db:
            return await db.scalar(select(func.count(KnowledgeBase.id)))

    try:
        assert run_in_worker(worker_query()) == run_in_worker(worker_query())
        print(
            "Consecutive worker jobs reused PostgreSQL pooled connections successfully"
        )
    finally:
        close_worker_loop()
