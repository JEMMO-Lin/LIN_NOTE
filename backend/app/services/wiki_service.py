"""Application service for the self-growing LLM Wiki."""
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import re
from types import SimpleNamespace
import unicodedata

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundError, PermissionError, ValidationError
from app.models.wiki_entry import WikiEntry
from app.schemas.wiki import WikiEntryUpdate
from app.services.interfaces.search_service import SearchHit


GLOBAL_SCOPE = "__all__"
SCOPE_KEYS = {
    "kb_ids",
    "topic_id",
    "folder_id",
    "content_ids",
    "include_descendants",
}


def normalize_question(question: str) -> str:
    """Normalize harmless typography differences without changing semantics."""
    normalized = unicodedata.normalize("NFKC", question).casefold().strip()
    return re.sub(r"\s+", " ", normalized)


def question_hash(normalized_question: str) -> str:
    return hashlib.sha256(normalized_question.encode("utf-8")).hexdigest()


@dataclass
class WikiLookup:
    entry: WikiEntry
    is_hit: bool


class WikiService:
    def __init__(self, db: AsyncSession, publish_threshold: int = 5):
        self.db = db
        self.publish_threshold = max(1, publish_threshold)

    async def sources_accessible(
        self,
        entry,
        query_scope: dict | None = None,
        require_sources: bool = True,
    ):
        from app.models.knowledge_point import KnowledgePoint
        from app.models.content_item import ContentItem
        from app.models.knowledge_base import KnowledgeBase
        from app.models.folder import Folder
        from app.models.organization import TopicNode, TopicPointLink
        raw_sources = entry.sources
        if raw_sources is not None and not isinstance(raw_sources, list):
            return False
        sources = list(raw_sources or [])
        if not sources:
            return not require_sources
        ids_list = []
        for item in sources:
            if not isinstance(item, dict):
                return False
            point_id = item.get("point_id")
            if not isinstance(point_id, str) or not point_id:
                return False
            content_id = item.get("content_id")
            if not isinstance(content_id, str) or not content_id:
                return False
            if item.get("title") is None:
                return False
            ids_list.append(point_id)
        ids = set(ids_list)
        rows = list(
            await self.db.execute(
                select(
                    KnowledgePoint.id,
                    KnowledgePoint.kb_id,
                    KnowledgePoint.content_id,
                )
                .join(ContentItem, KnowledgePoint.content_id == ContentItem.id)
                .join(KnowledgeBase, KnowledgePoint.kb_id == KnowledgeBase.id)
                .where(
                    KnowledgePoint.id.in_(ids),
                    KnowledgeBase.user_id == entry.user_id,
                    KnowledgePoint.archived.is_(False),
                    ContentItem.merge_status == "active",
                    ContentItem.distilled_text.is_not(None),
                    ContentItem.distilled_text != "",
                )
            )
        )
        found = {
            str(row.id): (str(row.kb_id), str(row.content_id)) for row in rows
        }
        if set(found) != ids:
            return False
        for item in sources:
            kb_id, content_id = found[str(item["point_id"])]
            if str(item.get("content_id")) != content_id:
                return False
            if item.get("kb_id") is not None and str(item.get("kb_id")) != kb_id:
                return False
        if not query_scope:
            return True
        if query_scope.get("content_ids") is not None:
            allowed_contents = {str(value) for value in query_scope.get("content_ids") or []}
            if not allowed_contents:
                return False
            return all(content_id in allowed_contents for _, content_id in found.values())
        kb_ids = {str(value) for value in query_scope.get("kb_ids") or []}
        if not kb_ids:
            return False
        owned = {str(value) for value in await self.db.scalars(
            select(KnowledgeBase.id).where(
                KnowledgeBase.user_id == entry.user_id,
                KnowledgeBase.id.in_(kb_ids),
            )
        )}
        if owned != kb_ids:
            return False
        folder_id = query_scope.get("folder_id")
        if folder_id:
            folder = await self.db.get(Folder, folder_id)
            if folder is None or str(folder.user_id) != str(entry.user_id):
                return False
            members = {
                str(value)
                for value in await self.db.scalars(
                    select(KnowledgeBase.id).where(
                        KnowledgeBase.user_id == entry.user_id,
                        KnowledgeBase.folder_id == folder_id,
                    )
                )
            }
            # A stored folder answer is only reusable while its membership snapshot matches.
            if members != kb_ids:
                return False
        topic_id = query_scope.get("topic_id")
        if topic_id:
            nodes = list(
                await self.db.scalars(
                    select(TopicNode).where(TopicNode.kb_id.in_(kb_ids))
                )
            )
            if str(topic_id) not in {str(node.id) for node in nodes}:
                return False
            selected_topics = {str(topic_id)}
            while True:
                expanded = selected_topics | {
                    str(node.id)
                    for node in nodes
                    if str(node.parent_id) in selected_topics
                }
                if expanded == selected_topics:
                    break
                selected_topics = expanded
            linked = {
                str(value)
                for value in await self.db.scalars(
                    select(TopicPointLink.point_id).where(
                        TopicPointLink.topic_id.in_(selected_topics),
                        TopicPointLink.status == "confirmed",
                        TopicPointLink.point_id.in_(ids),
                    )
                )
            }
            return ids <= linked
        linked = {
            str(value)
            for value in await self.db.scalars(
                select(TopicPointLink.point_id)
                .join(TopicNode, TopicPointLink.topic_id == TopicNode.id)
                .where(
                    TopicNode.kb_id.in_(kb_ids),
                    TopicPointLink.status == "confirmed",
                    TopicPointLink.point_id.in_(ids),
                )
            )
        }
        allowed = {point_id for point_id, (kb_id, _) in found.items() if kb_id in kb_ids}
        return ids <= (allowed | linked)

    @staticmethod
    def parse_scope(entry) -> dict | None:
        """Validate a stored query_scope using the same selectors as the UI."""
        raw = entry.query_scope
        if not isinstance(raw, dict):
            return None
        if set(raw) - SCOPE_KEYS:
            return None
        has_content = raw.get("content_ids") is not None
        has_folder = raw.get("folder_id") is not None
        has_topic = raw.get("topic_id") is not None
        has_kb = raw.get("kb_ids") is not None
        if sum((has_content, has_folder, has_topic)) > 1:
            return None

        def valid_ids(value):
            if not isinstance(value, list) or not value:
                return None
            if any(not isinstance(item, str) or not item.strip() for item in value):
                return None
            return list(dict.fromkeys(value))

        kb_ids = valid_ids(raw.get("kb_ids")) if has_kb else []
        if has_kb and kb_ids is None:
            return None
        include_descendants = raw.get("include_descendants")
        if include_descendants is not None and not isinstance(include_descendants, bool):
            return None
        if include_descendants is True and not has_topic:
            return None

        if has_content:
            content_ids = valid_ids(raw.get("content_ids"))
            if content_ids is None:
                return None
            return {
                "kind": "content",
                "kb_ids": kb_ids or [],
                "content_ids": content_ids,
                "validation_scope": raw,
            }
        if has_folder:
            folder_id = raw.get("folder_id")
            if not isinstance(folder_id, str) or not folder_id.strip():
                return None
            return {
                "kind": "folder",
                "kb_ids": kb_ids or [],
                "folder_id": folder_id,
                "validation_scope": raw,
            }
        if has_topic:
            topic_id = raw.get("topic_id")
            if not isinstance(topic_id, str) or not topic_id.strip():
                return None
            return {
                "kind": "topic",
                "kb_ids": kb_ids or [],
                "topic_id": topic_id,
                "validation_scope": raw,
            }
        if has_kb:
            if kb_ids is None:
                return None
            return {
                "kind": "multiple",
                "kb_ids": kb_ids,
                "validation_scope": raw,
            }
        if any(key != "include_descendants" for key in raw):
            return None
        if include_descendants is True:
            return None
        kb_id = entry.kb_id
        if kb_id is not None:
            return {
                "kind": "current",
                "kb_ids": [str(kb_id)],
                "validation_scope": {"kb_ids": [str(kb_id)]},
            }
        return {"kind": "global", "kb_ids": [], "validation_scope": None}

    async def scope_still_exists(self, user_id: str, scope: dict) -> bool:
        from app.models.knowledge_base import KnowledgeBase
        from app.models.folder import Folder
        from app.models.organization import TopicNode
        from app.models.content_item import ContentItem
        kind = scope["kind"]
        if kind == "global":
            return True
        kb_ids = {str(value) for value in scope.get("kb_ids") or []}
        owned_kbs = {
            str(value)
            for value in await self.db.scalars(
                select(KnowledgeBase.id).where(
                    KnowledgeBase.user_id == user_id,
                    KnowledgeBase.id.in_(kb_ids),
                )
            )
        } if kb_ids else set()
        if kb_ids and owned_kbs != kb_ids:
            return False
        if kind == "current":
            return bool(kb_ids)
        if kind == "multiple":
            return bool(kb_ids)
        if kind == "folder":
            if not kb_ids:
                return False
            folder = await self.db.get(Folder, scope["folder_id"])
            return folder is not None and str(folder.user_id) == str(user_id)
        if kind == "topic":
            if not kb_ids:
                return False
            node = await self.db.get(TopicNode, scope["topic_id"])
            return (
                node is not None
                and str(node.kb_id) in kb_ids
            )
        if kind == "content":
            content_ids = {str(value) for value in scope.get("content_ids") or []}
            rows = list(await self.db.execute(
                select(ContentItem.id, ContentItem.kb_id)
                .join(KnowledgeBase, ContentItem.kb_id == KnowledgeBase.id)
                .where(
                    ContentItem.id.in_(content_ids),
                    ContentItem.merge_status == "active",
                    KnowledgeBase.user_id == user_id,
                )
            ))
            if {str(row.id) for row in rows} != content_ids:
                return False
            if kb_ids and any(str(row.kb_id) not in kb_ids for row in rows):
                return False
            return True
        return False

    async def is_entry_valid(self, entry, require_sources: bool = False) -> bool:
        if not (entry.answer or "").strip():
            return False
        scope = self.parse_scope(entry)
        if scope is None:
            return False
        if not await self.scope_still_exists(str(entry.user_id), scope):
            return False
        if not isinstance(entry.sources, list) or not entry.sources:
            # Unverifiable answers (empty or malformed sources) are never reusable/exported.
            return False
        return await self.sources_accessible(
            entry, scope.get("validation_scope"), require_sources=True
        )

    async def public_entry(self, entry):
        """Single public/management validator: invalid entries render as safe shells."""
        if await self.is_entry_valid(entry, require_sources=True):
            return entry
        return self.masked_entry(entry)

    @staticmethod
    def masked_entry(entry):
        """Read-only view for an entry whose answer must not be shown as current."""
        return SimpleNamespace(
            id=entry.id,
            kb_id=entry.kb_id,
            scope_key=entry.scope_key,
            query_scope=entry.query_scope,
            question=entry.question,
            answer=None,
            sources=[],
            ask_count=entry.ask_count,
            is_published=False,
            published_at=None,
            created_at=entry.created_at,
            updated_at=entry.updated_at,
        )

    @staticmethod
    def _scope_key(query_scope: dict | None, kb_id: str | None) -> str:
        return (
            hashlib.sha256(
                json.dumps(query_scope, sort_keys=True).encode()
            ).hexdigest()[:32]
            if query_scope
            else kb_id or GLOBAL_SCOPE
        )

    async def _find_entry(
        self,
        user_id: str,
        question: str,
        kb_id: str | None,
        query_scope: dict | None = None,
    ):
        normalized = normalize_question(question)
        digest = question_hash(normalized)
        scope_key = self._scope_key(query_scope, kb_id)
        result = await self.db.execute(
            select(WikiEntry).where(
                WikiEntry.user_id == user_id,
                WikiEntry.scope_key == scope_key,
                WikiEntry.question_hash == digest,
            )
        )
        return result.scalar_one_or_none(), normalized, digest, scope_key

    async def lookup_for_answer(
        self,
        user_id: str,
        question: str,
        kb_id: str | None,
        query_scope: dict | None = None,
        validation_scope: dict | None = None,
    ) -> WikiLookup | None:
        """Look up a published hit without creating or counting a failed ask."""
        entry, _, _, _ = await self._find_entry(
            user_id, question, kb_id, query_scope
        )
        if entry is None:
            return None
        is_hit = bool(
            entry.is_published
            and entry.answer
            and await self.is_entry_valid(entry, require_sources=True)
        )
        if is_hit:
            entry.ask_count += 1
        return WikiLookup(entry=entry, is_hit=is_hit)

    async def save_learned_answer(
        self,
        user_id: str,
        question: str,
        kb_id: str | None,
        query_scope: dict | None,
        entry: WikiEntry | None,
        answer: str,
        hits: list[SearchHit],
    ) -> tuple[WikiEntry, bool]:
        """Create/count/update a candidate only after a real model answer."""
        _, normalized, digest, scope_key = await self._find_entry(
            user_id, question, kb_id, query_scope
        )
        if entry is None:
            entry = WikiEntry(
                user_id=user_id,
                kb_id=kb_id,
                scope_key=scope_key,
                query_scope=query_scope or {},
                question=question.strip(),
                normalized_question=normalized,
                question_hash=digest,
                ask_count=1,
            )
            try:
                # The savepoint keeps simultaneous first asks from aborting the
                # whole request transaction when the unique key wins elsewhere.
                async with self.db.begin_nested():
                    self.db.add(entry)
                    await self.db.flush()
            except IntegrityError:
                result = await self.db.execute(
                    select(WikiEntry).where(
                        WikiEntry.user_id == user_id,
                        WikiEntry.scope_key == scope_key,
                        WikiEntry.question_hash == digest,
                    )
                )
                entry = result.scalar_one()
                entry.ask_count += 1
        else:
            entry.ask_count += 1
        just_published = await self.learn(entry, answer, hits)
        return entry, just_published

    async def record_and_lookup(
        self,
        user_id: str,
        question: str,
        kb_id: str | None,
        query_scope: dict | None = None,
        validation_scope: dict | None = None,
    ) -> WikiLookup:
        """Count this question and return a published exact-normalized match."""
        entry, normalized, digest, scope_key = await self._find_entry(
            user_id, question, kb_id, query_scope
        )
        if entry is None:
            entry = WikiEntry(
                user_id=user_id,
                kb_id=kb_id,
                scope_key=scope_key,
                query_scope=query_scope or {},
                question=question.strip(),
                normalized_question=normalized,
                question_hash=digest,
                ask_count=1,
            )
            try:
                # The savepoint keeps simultaneous first asks from aborting the
                # whole request transaction when the unique key wins elsewhere.
                async with self.db.begin_nested():
                    self.db.add(entry)
                    await self.db.flush()
            except IntegrityError:
                result = await self.db.execute(
                    select(WikiEntry).where(
                        WikiEntry.user_id == user_id,
                        WikiEntry.scope_key == scope_key,
                        WikiEntry.question_hash == digest,
                    )
                )
                entry = result.scalar_one()
                entry.ask_count += 1
        else:
            entry.ask_count += 1

        return WikiLookup(
            entry=entry,
            is_hit=bool(
                entry.is_published
                and entry.answer
                and await self.is_entry_valid(entry, require_sources=True)
            ),
        )

    async def learn(
        self, entry: WikiEntry, answer: str, hits: list[SearchHit]
    ) -> bool:
        """Refresh the candidate and publish it once it is frequently asked."""
        entry.answer = answer
        entry.sources = [
            {
                "point_id": hit.point_id,
                "title": hit.title,
                "content": hit.content,
                "score": hit.score,
                "content_id": hit.content_id,
                "kb_id": hit.kb_id,
                "content_title": hit.content_title,
            }
            for hit in hits
        ]
        just_published = (
            not entry.is_published and entry.ask_count >= self.publish_threshold
        )
        if just_published:
            entry.is_published = True
            entry.published_at = datetime.now(timezone.utc)
        await self.db.flush()
        return just_published

    @staticmethod
    def restore_sources(entry: WikiEntry) -> list[SearchHit]:
        return [
            SearchHit(
                point_id=item["point_id"],
                title=item["title"],
                content=item["content"],
                score=float(item.get("score", 0)),
                content_id=item.get("content_id"),
                kb_id=item.get("kb_id"),
                content_title=item.get("content_title"),
            )
            for item in (entry.sources or [])
            if item.get("point_id") and item.get("title") is not None
        ]

    async def list_entries(
        self,
        user_id: str,
        kb_id: str | None = None,
        published_only: bool = True,
    ) -> list[WikiEntry]:
        stmt = select(WikiEntry).where(WikiEntry.user_id == user_id)
        if kb_id is not None:
            stmt = stmt.where(WikiEntry.kb_id == kb_id)
        result = await self.db.execute(
            stmt.order_by(WikiEntry.ask_count.desc(), WikiEntry.updated_at.desc())
        )
        entries = []
        for entry in result.scalars().all():
            view = await self.public_entry(entry)
            if published_only and not view.is_published:
                continue
            entries.append(view)
        return entries

    async def get_entry(self, user_id: str, entry_id: str) -> WikiEntry:
        entry = await self.db.get(WikiEntry, entry_id)
        if entry is None:
            raise NotFoundError("Wiki 条目不存在")
        if str(entry.user_id) != user_id:
            raise PermissionError("无权访问该 Wiki 条目")
        # Invalidated/unverifiable entries stay manageable (e.g. deletable) for the owner;
        # reuse, export and direct republish are blocked by their own validation checks.
        return entry

    async def update_entry(
        self, user_id: str, entry_id: str, payload: WikiEntryUpdate
    ) -> WikiEntry:
        entry = await self.get_entry(user_id, entry_id)
        # Unified pre-write guard: every PATCH on invalid/unverifiable entries is 422
        # before any field mutation or database write.
        if not await self.is_entry_valid(entry, require_sources=True):
            raise ValidationError("旧答案已失效或无法验证，不能直接编辑、发布或修改问题；请重新提问生成")
        values = payload.model_dump(exclude_unset=True, exclude_none=True)
        if "question" in values:
            normalized = normalize_question(values["question"])
            if not normalized:
                raise ValidationError("问题不能为空")
            digest = question_hash(normalized)
            duplicate = await self.db.scalar(select(WikiEntry.id).where(
                WikiEntry.user_id == user_id, WikiEntry.scope_key == entry.scope_key,
                WikiEntry.question_hash == digest, WikiEntry.id != entry.id,
            ))
            if duplicate is not None:
                raise ValidationError("当前范围已存在相同问题的 Wiki 条目")
            entry.question = values["question"].strip()
            entry.normalized_question = normalized
            entry.question_hash = digest
        if "answer" in values:
            if not values["answer"].strip():
                raise ValidationError("答案不能为空")
            entry.answer = values["answer"].strip()
        if "is_published" in values:
            if values["is_published"] and not (entry.answer or "").strip():
                raise ValidationError("没有答案的候选条目不能发布到 Wiki")
            entry.is_published = values["is_published"]
            entry.published_at = (
                datetime.now(timezone.utc) if values["is_published"] else None
            )
        await self.db.flush()
        await self.db.refresh(entry)
        return entry

    async def delete_entry(self, user_id: str, entry_id: str) -> None:
        entry = await self.get_entry(user_id, entry_id)
        await self.db.delete(entry)
        await self.db.flush()
