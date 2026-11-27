"""Best-effort index maintenance after business commits; SQL remains authoritative."""

import logging
from app.core.database import async_session_factory
from app.models.content_item import ContentItem
from app.infrastructure.vector_store.chroma_store import (
    get_vector_store,
    CONTENT_COLLECTION,
    KNOWLEDGE_POINT_COLLECTION,
)

logger = logging.getLogger(__name__)


async def remove_library(kb_id):
    try:
        store = get_vector_store()
        for collection in (CONTENT_COLLECTION, KNOWLEDGE_POINT_COLLECTION):
            await store.delete_where(collection, {"kb_id": str(kb_id)})
    except Exception:
        logger.warning(
            "Library index cleanup unavailable; authorized SQL filtering remains active"
        )


async def sync_materials(content_ids):
    from app.workers.tasks import _index_content

    for content_id in set(str(value) for value in content_ids):
        try:
            store = get_vector_store()
            for collection in (CONTENT_COLLECTION, KNOWLEDGE_POINT_COLLECTION):
                await store.delete_where(collection, {"content_id": content_id})
            async with async_session_factory() as db:
                item = await db.get(ContentItem, content_id)
                indexable = (
                    item is not None
                    and item.merge_status == "active"
                    and item.status == "processed"
                    and bool(item.distilled_text)
                )
            if indexable:
                await _index_content(content_id)
        except Exception:
            logger.warning(
                "Material index update unavailable; authorized SQL filtering remains active"
            )
