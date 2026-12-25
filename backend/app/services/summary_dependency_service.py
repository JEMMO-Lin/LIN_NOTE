"""Targeted chapter-summary staleness tracking.

A chapter summary depends on the actual active knowledge-point input of its
own subtree (including cross-library links) and its content.  Mutations only
mark the latest summary of candidate chapters whose real model input changed;
unrelated branches and ancestors whose unique input set stayed the same remain
clean.  Candidate subtrees are snapshotted in batches, avoiding per-chapter
scans of the whole library.
"""
from sqlalchemy import select

from app.models.content_item import ContentItem
from app.models.knowledge_base import KnowledgeBase
from app.models.knowledge_point import KnowledgePoint
from app.models.organization import (
    KnowledgeTag,
    PointTag,
    TopicNode,
    TopicPointLink,
    TopicSummary,
)


class SummaryDependencyService:
    def __init__(self, db):
        self.db = db

    @staticmethod
    def _ids(values):
        return {str(value) for value in values if value}

    async def linked_topic_ids(self, *, point_ids=(), content_ids=()):
        """Chapters currently listing these points through confirmed positions."""
        point_ids = self._ids(point_ids)
        content_ids = self._ids(content_ids)
        if not point_ids and content_ids:
            point_ids = self._ids(
                await self.db.scalars(
                    select(KnowledgePoint.id).where(
                        KnowledgePoint.content_id.in_(content_ids)
                    )
                )
            )
        if not point_ids:
            return set()
        return self._ids(
            await self.db.scalars(
                select(TopicPointLink.topic_id).where(
                    TopicPointLink.point_id.in_(point_ids),
                    TopicPointLink.status == "confirmed",
                )
            )
        )

    async def topic_ids_with_ancestors(self, topic_ids):
        topic_ids = self._ids(topic_ids)
        if not topic_ids:
            return set()
        existing = list(
            await self.db.scalars(
                select(TopicNode).where(TopicNode.id.in_(topic_ids))
            )
        )
        if not existing:
            return set()
        kb_ids = {node.kb_id for node in existing}
        nodes = list(
            await self.db.scalars(
                select(TopicNode).where(TopicNode.kb_id.in_(kb_ids))
            )
        )
        parents = {
            str(node.id): str(node.parent_id) if node.parent_id else None
            for node in nodes
        }
        result = set()
        for topic_id in topic_ids:
            current = topic_id
            while current and current in parents and current not in result:
                result.add(current)
                current = parents[current]
        return result

    @staticmethod
    def _point_signature(row, tags):
        """Canonical snapshot of the fields sent to the summary model."""
        return (
            str(row.id),
            str(row.content_id),
            str(row.kb_id),
            row.title,
            row.content,
            float(row.importance or 0),
            row.category or "",
            tuple(str(value) for value in (row.related_points or [])),
            tuple(str(tag) for tag in tags),
            bool(row.archived),
            bool(row.manual_edited),
            row.extraction_source or "",
            int(row.version or 0),
            row.created_at.isoformat() if row.created_at else "",
            row.updated_at.isoformat() if row.updated_at else "",
        )

    async def summary_inputs(self, topic_ids):
        """Snapshot actual summary point inputs for candidate chapters only.

        The query mirrors TopicService.detail's point selection (confirmed
        positions in the subtree, unarchived points, active materials, owner's
        KBs, ordered by importance desc and id), then queues only candidate
        subtrees and batches links/points instead of scanning every chapter.
        """
        topic_ids = self._ids(topic_ids)
        result = {topic_id: () for topic_id in topic_ids}
        if not topic_ids:
            return result
        selected_nodes = list(
            await self.db.scalars(
                select(TopicNode).where(TopicNode.id.in_(topic_ids))
            )
        )
        selected_ids = {str(node.id) for node in selected_nodes}
        if not selected_ids:
            return result
        kb_ids = {node.kb_id for node in selected_nodes}
        owner_rows = list(
            await self.db.execute(
                select(KnowledgeBase.id, KnowledgeBase.user_id).where(
                    KnowledgeBase.id.in_(kb_ids)
                )
            )
        )
        owner_ids = {row[1] for row in owner_rows}
        if not owner_ids:
            return result
        nodes = list(
            await self.db.scalars(
                select(TopicNode).where(TopicNode.kb_id.in_(kb_ids))
            )
        )
        children = {}
        for node in nodes:
            parent_id = str(node.parent_id) if node.parent_id else None
            children.setdefault(parent_id, []).append(str(node.id))
        scopes = {}
        needed_nodes = set()
        for topic_id in topic_ids:
            if topic_id not in selected_ids:
                continue
            scope = {topic_id}
            stack = [topic_id]
            while stack:
                current = stack.pop()
                for child_id in children.get(current, ()):
                    if child_id not in scope:
                        scope.add(child_id)
                        stack.append(child_id)
            scopes[topic_id] = scope
            needed_nodes.update(scope)
        if not scopes:
            return result
        links = list(
            await self.db.execute(
                select(TopicPointLink.topic_id, TopicPointLink.point_id).where(
                    TopicPointLink.topic_id.in_(needed_nodes),
                    TopicPointLink.status == "confirmed",
                )
            )
        )
        points_by_node = {}
        all_point_ids = set()
        for topic_id, point_id in links:
            key = str(topic_id)
            point_key = str(point_id)
            points_by_node.setdefault(key, set()).add(point_key)
            all_point_ids.add(point_key)
        if not all_point_ids:
            return result
        # Project columns into plain Row values instead of hydrating or refreshing
        # ORM KnowledgePoint entities: a snapshot must never overwrite pending ORM
        # writes (such as content/manual_edited) before the caller flushes them.
        point_rows = list(
            await self.db.execute(
                select(
                    KnowledgePoint.id,
                    KnowledgePoint.content_id,
                    KnowledgePoint.kb_id,
                    KnowledgePoint.title,
                    KnowledgePoint.content,
                    KnowledgePoint.importance,
                    KnowledgePoint.category,
                    KnowledgePoint.related_points,
                    KnowledgePoint.archived,
                    KnowledgePoint.manual_edited,
                    KnowledgePoint.extraction_source,
                    KnowledgePoint.version,
                    KnowledgePoint.created_at,
                    KnowledgePoint.updated_at,
                )
                .join(ContentItem, KnowledgePoint.content_id == ContentItem.id)
                .join(KnowledgeBase, KnowledgePoint.kb_id == KnowledgeBase.id)
                .where(
                    KnowledgePoint.id.in_(all_point_ids),
                    KnowledgePoint.archived.is_(False),
                    ContentItem.merge_status == "active",
                    KnowledgeBase.user_id.in_(owner_ids),
                )
                .order_by(KnowledgePoint.importance.desc(), KnowledgePoint.id)
            )
        )
        tag_rows = list(
            await self.db.execute(
                select(PointTag.point_id, KnowledgeTag.name)
                .join(KnowledgeTag, PointTag.tag_id == KnowledgeTag.id)
                .where(PointTag.point_id.in_(all_point_ids))
            )
        )
        tags_by_point = {}
        for point_id, name in tag_rows:
            tags_by_point.setdefault(str(point_id), []).append(str(name))
        signatures = {
            str(row.id): self._point_signature(
                row, sorted(tags_by_point.get(str(row.id), ()))
            )
            for row in point_rows
        }
        ordered_ids = [str(row.id) for row in point_rows]
        for topic_id, scope in scopes.items():
            point_ids = set()
            for node_id in scope:
                point_ids.update(points_by_node.get(node_id, ()))
            result[topic_id] = tuple(
                signatures[point_id]
                for point_id in ordered_ids
                if point_id in point_ids
            )
        return result

    async def snapshot_candidates(self, topic_ids, *, include_ancestors=True):
        """Return candidate chapter ids and their before-change input snapshots."""
        direct = self._ids(topic_ids)
        if not direct:
            return set(), {}
        candidates = (
            await self.topic_ids_with_ancestors(direct)
            if include_ancestors
            else direct
        )
        return candidates, await self.summary_inputs(candidates)

    async def mark_changed_topics(self, candidate_ids, before):
        """Mark only latest summaries whose actual input differs after a change."""
        topic_ids = self._ids(candidate_ids)
        if not topic_ids:
            return set()
        # New input must be read after pending transaction writes are flushed;
        # flush keeps the transaction atomic and never commits early.
        await self.db.flush()
        after = await self.summary_inputs(topic_ids)
        changed = {
            topic_id
            for topic_id in topic_ids
            if before.get(topic_id, ()) != after.get(topic_id, ())
        }
        if not changed:
            return set()
        return await self.mark_topics_dirty(changed, include_ancestors=False)

    async def mark_topics_dirty(self, topic_ids, *, include_ancestors=True):
        """Mark only each chapter's latest summary dirty; never create summaries."""
        topic_ids = self._ids(topic_ids)
        if not topic_ids:
            return set()
        if include_ancestors:
            topic_ids = await self.topic_ids_with_ancestors(topic_ids)
        if not topic_ids:
            return set()
        rows = list(
            await self.db.scalars(
                select(TopicSummary).where(TopicSummary.topic_id.in_(topic_ids))
            )
        )
        latest = {}
        for row in rows:
            key = str(row.topic_id)
            if key not in latest or row.version > latest[key].version:
                latest[key] = row
        changed = False
        for row in latest.values():
            if not row.dirty:
                row.dirty = True
                changed = True
        if changed:
            await self.db.flush()
        return set(latest)

    async def mark_points_dirty(self, point_ids=(), *, include_ancestors=True):
        topics = await self.linked_topic_ids(point_ids=point_ids)
        return await self.mark_topics_dirty(topics, include_ancestors=include_ancestors)

    async def mark_contents_dirty(self, content_ids=(), *, include_ancestors=True):
        topics = await self.linked_topic_ids(content_ids=content_ids)
        return await self.mark_topics_dirty(topics, include_ancestors=include_ancestors)
