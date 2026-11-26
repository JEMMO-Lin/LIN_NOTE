import asyncio

from sqlalchemy import select
from app.core.database import async_session_factory
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from app.models.organization import TopicPointLink
from app.services.point_reconciliation_service import PointReconciliationService
from test_api_workflows import create_kb, register_and_login
from test_topics import add_topic


def test_exact_reprocessing_preserves_identity_and_manual_placement(client):
    headers = register_and_login(client, "stable-point")
    kb = create_kb(client, headers)
    node = add_topic(client, headers, kb["id"], "绘画", 0)

    async def run():
        async with async_session_factory() as db:
            item = ContentItem(kb_id=kb["id"], title="绘画材料", original_text="证据原文", source_type="text", status="processed")
            db.add(item)
            await db.flush()
            service = PointReconciliationService(db)
            values = [{"title": "互补色搭配", "content": "在色相环选择相对的颜色。", "tags": ["配色", "配色"]}]
            await service.reconcile(item, values)
            point = await db.scalar(select(KnowledgePoint).where(KnowledgePoint.content_id == item.id))
            point_id = point.id
            db.add(TopicPointLink(point_id=point_id, topic_id=node["id"], is_primary=True, origin="manual", status="confirmed"))
            await db.flush()
            await service.reconcile(item, values)
            point = await db.get(KnowledgePoint, point_id)
            assert not point.archived
            link = await db.scalar(select(TopicPointLink).where(TopicPointLink.point_id == point_id))
            assert link.is_primary and link.status == "confirmed"
            await service.reconcile(item, [{"title": "火候控制", "content": "调整热源以控制熟度。", "tags": ["烹饪"]}])
            await db.refresh(point)
            await db.refresh(link)
            assert point.archived and link.status == "review"
            assert item.original_text == "证据原文"
            await db.commit()

    asyncio.run(run())
