"""Run against the disposable knowflow_test PostgreSQL database, then roll back."""
import asyncio
from pathlib import Path
import sys
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy.engine import make_url

from app.core.config import settings
from app.core.database import async_session_factory, engine
from app.core.exceptions import AppException
from app.models.user import User
from app.schemas.knowledge_base import KnowledgeBaseCreate
from app.schemas.organization import TopicCreate, TopicUpdate
from app.services.knowledge_base_service import KnowledgeBaseService
from app.services.topic_service import TopicService


async def main():
    url = make_url(settings.database_url)
    if url.get_backend_name() != "postgresql" or url.database != "knowflow_test":
        raise RuntimeError("This check requires the dedicated knowflow_test PostgreSQL database")
    try:
        async with async_session_factory() as db:
            user = User(username=f"test-{uuid.uuid4()}", email=f"{uuid.uuid4()}@example.com", hashed_password="test-only")
            db.add(user)
            await db.flush()
            uid = str(user.id)
            kb = await KnowledgeBaseService(db).create_kb(uid, KnowledgeBaseCreate(name="PostgreSQL organization check"))
            service = TopicService(db)
            root = await service.create(uid, str(kb.id), TopicCreate(name="Root", expected_version=0))
            child = await service.create(uid, str(kb.id), TopicCreate(name="Child", parent_id=str(root.id), expected_version=1))
            try:
                await service.edit(uid, str(root.id), TopicUpdate(parent_id=str(child.id), expected_version=2))
                raise AssertionError("Cycle was accepted")
            except AppException as error:
                assert error.status_code == 422
            await service.delete(uid, str(root.id), 2)
            await db.refresh(child)
            assert child.parent_id is None
            assert len(await service.nodes(uid, str(kb.id))) == 1
            await db.rollback()
        print("PostgreSQL topic persistence, cycle validation and reparenting passed; fixtures rolled back")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
