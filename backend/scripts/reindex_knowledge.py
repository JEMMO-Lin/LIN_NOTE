"""Explicit deployment-index rebuild; may call the configured embedding service.

Usage: python scripts/reindex_knowledge.py --confirm-external-embedding
"""

import argparse
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import select
from app.core.database import async_session_factory, engine
from app.models.content_item import ContentItem
from app.workers.tasks import _index_content
from app.infrastructure.vector_store.chroma_store import (
    get_vector_store,
    CONTENT_COLLECTION,
    KNOWLEDGE_POINT_COLLECTION,
)


async def main():
    try:
        store = get_vector_store()
        for collection in (CONTENT_COLLECTION, KNOWLEDGE_POINT_COLLECTION):
            await store.clear_knowledge_index(collection)
        async with async_session_factory() as db:
            ids = list(
                await db.scalars(
                    select(ContentItem.id).where(
                        ContentItem.merge_status == "active",
                        ContentItem.distilled_text.is_not(None),
                    )
                )
            )
        for content_id in ids:
            await _index_content(str(content_id))
        print(
            f"Rebuilt {len(ids)} material indexes with the deployment embedding profile."
        )
    finally:
        await engine.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--confirm-external-embedding", action="store_true", required=True
    )
    parser.parse_args()
    asyncio.run(main())
