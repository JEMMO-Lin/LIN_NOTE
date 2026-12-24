"""Targeted invalidation for learned Wiki answers.

Knowledge changes used to clear every Wiki entry of the account.  This service
keeps unrelated and unverifiable entries intact and only clears entries whose
sources or scope are definitely affected by the change.
"""
from sqlalchemy import select

from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from app.models.wiki_entry import WikiEntry
from app.services.wiki_service import WikiService


class WikiInvalidationService:
    def __init__(self, db):
        self.db = db

    async def _entries(self, user_id: str) -> list[WikiEntry]:
        return list(
            await self.db.scalars(
                select(WikiEntry).where(WikiEntry.user_id == user_id)
            )
        )

    @staticmethod
    def _parse_sources(entry: WikiEntry) -> list[dict] | None:
        raw = entry.sources
        if not isinstance(raw, list) or not raw:
            return None
        parsed = []
        for item in raw:
            if not isinstance(item, dict):
                return None
            point_id = item.get("point_id")
            content_id = item.get("content_id")
            if (
                not isinstance(point_id, str)
                or not point_id
                or not isinstance(content_id, str)
                or not content_id
            ):
                return None
            parsed.append(item)
        return parsed

    @staticmethod
    def _explicit_scope_includes_kb(entry: WikiEntry, kb_id: str) -> bool:
        raw = entry.query_scope
        if not isinstance(raw, dict):
            return False
        scope_kbs = raw.get("kb_ids")
        if not isinstance(scope_kbs, list) or not scope_kbs:
            return False
        if not all(isinstance(value, str) and value for value in scope_kbs):
            return False
        return str(kb_id) in {str(value) for value in scope_kbs}

    async def _invalidate(self, entries) -> None:
        changed = False
        for entry in entries:
            if (
                entry.answer is not None
                or entry.sources
                or entry.is_published
                or entry.published_at is not None
            ):
                # Keep the question, count and scope; remove only stale answer data.
                entry.answer = None
                entry.sources = []
                entry.is_published = False
                entry.published_at = None
                changed = True
        if changed:
            await self.db.flush()

    async def sources_changed(
        self,
        user_id: str,
        kb_id: str,
        *,
        point_ids=(),
        content_ids=(),
    ) -> None:
        """Invalidate entries definitely citing changed knowledge or selected sources."""
        point_ids = {str(value) for value in point_ids if value}
        content_ids = {str(value) for value in content_ids if value}
        if not point_ids and not content_ids:
            return
        targets = []
        for entry in await self._entries(user_id):
            raw = entry.query_scope if isinstance(entry.query_scope, dict) else {}
            selected_contents = raw.get("content_ids")
            selected_content_ids = (
                {str(value) for value in selected_contents}
                if isinstance(selected_contents, list)
                and all(isinstance(value, str) for value in selected_contents)
                else set()
            )
            if content_ids and selected_content_ids & content_ids:
                # The explicit selected-material scope itself changed.
                targets.append(entry)
                continue
            parsed = self._parse_sources(entry)
            if parsed is None:
                # Unverifiable legacy sources are preserved but never reusable/exported.
                continue
            if any(
                str(item.get("point_id")) in point_ids
                or str(item.get("content_id")) in content_ids
                for item in parsed
            ):
                targets.append(entry)
        await self._invalidate(targets)

    async def revalidate_topic_scoped(
        self, user_id: str, kb_ids
    ) -> None:
        """Re-check topic-scoped entries after tree or placement changes."""
        affected = {str(value) for value in kb_ids if value}
        if not affected:
            return
        wiki = WikiService(self.db)
        targets = []
        for entry in await self._entries(user_id):
            raw = entry.query_scope
            if not isinstance(raw, dict):
                continue
            topic_id = raw.get("topic_id")
            if not isinstance(topic_id, str) or not topic_id.strip():
                continue
            scope_kbs = raw.get("kb_ids")
            if (
                not isinstance(scope_kbs, list)
                or not scope_kbs
                or not all(isinstance(value, str) and value for value in scope_kbs)
            ):
                continue
            if not ({str(value) for value in scope_kbs} & affected):
                continue
            scope = wiki.parse_scope(entry)
            if scope is None or scope.get("kind") != "topic":
                continue
            # The caller has already persisted the tree/placement change and flushed.
            if not await wiki.scope_still_exists(str(entry.user_id), scope):
                targets.append(entry)
                continue
            if self._parse_sources(entry) is None:
                # Unverifiable sources are preserved and blocked by reuse/export checks.
                continue
            if not await wiki.is_entry_valid(entry, require_sources=False):
                targets.append(entry)
        await self._invalidate(targets)

    async def folder_changed(self, user_id: str, folder_ids) -> None:
        """Folder scope membership changed or disappeared."""
        changed = {str(value) for value in folder_ids if value}
        if not changed:
            return
        targets = []
        for entry in await self._entries(user_id):
            raw = entry.query_scope
            if not isinstance(raw, dict):
                continue
            folder_id = raw.get("folder_id")
            if isinstance(folder_id, str) and folder_id in changed:
                targets.append(entry)
        await self._invalidate(targets)

    async def capture_kb_references(self, kb_id: str) -> dict:
        kb_id = str(kb_id)
        point_ids = {
            str(value)
            for value in await self.db.scalars(
                select(KnowledgePoint.id).where(KnowledgePoint.kb_id == kb_id)
            )
        }
        content_ids = {
            str(value)
            for value in await self.db.scalars(
                select(ContentItem.id).where(ContentItem.kb_id == kb_id)
            )
        }
        return {"point_ids": point_ids, "content_ids": content_ids}

    async def kb_deleted(
        self,
        user_id: str,
        kb_id: str,
        *,
        point_ids=(),
        content_ids=(),
    ) -> None:
        """Invalidate surviving entries after the library deletion was flushed."""
        kb_id = str(kb_id)
        point_ids = {str(value) for value in point_ids if value}
        content_ids = {str(value) for value in content_ids if value}
        targets = []
        for entry in await self._entries(user_id):
            explicit = self._explicit_scope_includes_kb(entry, kb_id)
            parsed = self._parse_sources(entry)
            direct = bool(
                parsed
                and any(
                    str(item.get("kb_id") or "") == kb_id
                    or str(item.get("point_id")) in point_ids
                    or str(item.get("content_id")) in content_ids
                    for item in parsed
                )
            )
            if explicit or direct:
                targets.append(entry)
        await self._invalidate(targets)
