"""Verify legacy data across upgrade/downgrade on an EMPTY disposable database.

DATABASE_URL must select knowflow_test (PostgreSQL) or .tmp-organization-verification.db.
Never run against production. Fixtures remain available for inspection.
"""
import asyncio
from pathlib import Path
import sys
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from alembic import command
from alembic.config import Config
from sqlalchemy import inspect, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import settings

url = make_url(settings.database_url)
if not ((url.get_backend_name() == "postgresql" and url.database == "knowflow_test") or
        (url.get_backend_name() == "sqlite" and Path(url.database).name.startswith(".tmp-organization-verification") and Path(url.database).suffix == ".db")):
    raise RuntimeError("Only the explicitly named disposable databases are accepted")

ids = [str(uuid.uuid4()) for _ in range(4)]


async def check_empty():
    engine = create_async_engine(settings.database_url)
    try:
        async with engine.connect() as conn:
            tables = await conn.run_sync(lambda sync: inspect(sync).get_table_names())
            if tables:
                raise RuntimeError("A fresh empty test database is required")
    finally:
        await engine.dispose()


async def seed():
    engine = create_async_engine(settings.database_url)
    try:
        async with engine.begin() as conn:
            await conn.execute(text("INSERT INTO users (id,username,email,hashed_password,is_active) VALUES (:id,'migration-test','migration@example.com','test-only',true)"), {"id": ids[0]})
            await conn.execute(text("INSERT INTO knowledge_bases (id,user_id,name) VALUES (:id,:uid,'Legacy library')"), {"id": ids[1], "uid": ids[0]})
            await conn.execute(text("INSERT INTO content_items (id,kb_id,source_type,title,original_text,distilled_text,summary) VALUES (:id,:kb,'text','Legacy title','Original evidence','Distilled knowledge','Legacy summary')"), {"id": ids[2], "kb": ids[1]})
            await conn.execute(text("INSERT INTO knowledge_points (id,kb_id,content_id,title,content) VALUES (:id,:kb,:cid,'Legacy concept','Independent explanation')"), {"id": ids[3], "kb": ids[1], "cid": ids[2]})
    finally:
        await engine.dispose()


async def verify(extended):
    engine = create_async_engine(settings.database_url)
    try:
        async with engine.connect() as conn:
            row = (await conn.execute(text("SELECT title,original_text,summary FROM content_items WHERE id=:id"), {"id": ids[2]})).one()
            assert tuple(row) == ("Legacy title", "Original evidence", "Legacy summary")
            assert (await conn.execute(text("SELECT id,title,content FROM knowledge_points WHERE id=:id"), {"id": ids[3]})).one()[1:] == ("Legacy concept", "Independent explanation")
            if extended:
                assert await conn.scalar(text("SELECT count(*) FROM topic_nodes")) == 0
                assert await conn.scalar(text("SELECT tree_version FROM knowledge_bases WHERE id=:id"), {"id": ids[1]}) == 0
                assert await conn.scalar(text("SELECT collection_topic_id FROM content_items WHERE id=:id"), {"id": ids[2]}) is None
                assert not await conn.scalar(text("SELECT archived FROM knowledge_points WHERE id=:id"), {"id": ids[3]})
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(check_empty())
    config = Config("alembic.ini")
    command.upgrade(config, "a13b7c9d025e")
    asyncio.run(seed())
    command.upgrade(config, "head")
    asyncio.run(verify(True))
    command.downgrade(config, "a13b7c9d025e")
    asyncio.run(verify(False))
    command.upgrade(config, "head")
    asyncio.run(verify(True))
    print(f"{url.get_backend_name()}: legacy IDs/text retained across upgrade, downgrade and re-upgrade")
