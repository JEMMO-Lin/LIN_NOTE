"""Persistent, relational knowledge organization within a knowledge base."""
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, GUID, JSONB, TimestampMixin, UUIDPrimaryKey


class TopicNode(Base, UUIDPrimaryKey, TimestampMixin):
    __tablename__ = "topic_nodes"
    kb_id: Mapped[str] = mapped_column(GUID(), ForeignKey("knowledge_bases.id", ondelete="CASCADE"), index=True)
    parent_id: Mapped[str | None] = mapped_column(GUID(), ForeignKey("topic_nodes.id", ondelete="SET NULL"), nullable=True)
    name: Mapped[str] = mapped_column(String(100))
    description: Mapped[str] = mapped_column(Text, default="", server_default="")
    position: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    origin: Mapped[str] = mapped_column(String(10), default="manual", server_default="manual")
    protected: Mapped[bool] = mapped_column(Boolean, default=True, server_default=text("true"))


class TopicPointLink(Base, UUIDPrimaryKey):
    __tablename__ = "topic_point_links"
    __table_args__ = (
        UniqueConstraint("point_id", "topic_id", name="uq_point_topic"),
        Index("uq_confirmed_primary_topic", "point_id", unique=True,
              sqlite_where=text("is_primary = 1 AND status = 'confirmed'"),
              postgresql_where=text("is_primary = true AND status = 'confirmed'")),
    )
    point_id: Mapped[str] = mapped_column(GUID(), ForeignKey("knowledge_points.id", ondelete="CASCADE"), index=True)
    topic_id: Mapped[str] = mapped_column(GUID(), ForeignKey("topic_nodes.id", ondelete="CASCADE"), index=True)
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False)
    origin: Mapped[str] = mapped_column(String(10), default="manual")
    status: Mapped[str] = mapped_column(String(12), default="confirmed")
    confidence: Mapped[float | None] = mapped_column(nullable=True)
    reason: Mapped[str] = mapped_column(Text, default="")


class KnowledgeTag(Base, UUIDPrimaryKey):
    __tablename__ = "knowledge_tags"
    __table_args__ = (UniqueConstraint("user_id", "normalized_name", name="uq_user_tag"),)
    user_id: Mapped[str] = mapped_column(GUID(), ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(50))
    normalized_name: Mapped[str] = mapped_column(String(100))


class TagAlias(Base, UUIDPrimaryKey):
    __tablename__ = "tag_aliases"
    __table_args__ = (UniqueConstraint("user_id", "normalized_name", name="uq_user_tag_alias"),)
    user_id: Mapped[str] = mapped_column(GUID(), ForeignKey("users.id", ondelete="CASCADE"))
    tag_id: Mapped[str] = mapped_column(GUID(), ForeignKey("knowledge_tags.id", ondelete="CASCADE"))
    normalized_name: Mapped[str] = mapped_column(String(100))


class PointTag(Base, UUIDPrimaryKey):
    __tablename__ = "point_tags"
    __table_args__ = (UniqueConstraint("point_id", "tag_id", name="uq_point_tag"),)
    point_id: Mapped[str] = mapped_column(GUID(), ForeignKey("knowledge_points.id", ondelete="CASCADE"))
    tag_id: Mapped[str] = mapped_column(GUID(), ForeignKey("knowledge_tags.id", ondelete="CASCADE"))


class TopicSummary(Base, UUIDPrimaryKey, TimestampMixin):
    __tablename__ = "topic_summaries"
    __table_args__ = (UniqueConstraint("topic_id", "version", name="uq_topic_summary_version"),)
    topic_id: Mapped[str] = mapped_column(GUID(), ForeignKey("topic_nodes.id", ondelete="CASCADE"), index=True)
    version: Mapped[int] = mapped_column(Integer)
    input_version: Mapped[int] = mapped_column(Integer)
    body: Mapped[str] = mapped_column(Text)
    sources: Mapped[list] = mapped_column(JSONB(), default=list)
    dirty: Mapped[bool] = mapped_column(Boolean, default=False)


class OrganizationJob(Base, UUIDPrimaryKey, TimestampMixin):
    __tablename__ = "organization_jobs"
    __table_args__ = (UniqueConstraint("kb_id", "request_key", name="uq_organization_request"),)
    user_id: Mapped[str] = mapped_column(GUID(), ForeignKey("users.id", ondelete="CASCADE"))
    kb_id: Mapped[str] = mapped_column(GUID(), ForeignKey("knowledge_bases.id", ondelete="CASCADE"), index=True)
    request_key: Mapped[str] = mapped_column(String(100))
    kind: Mapped[str] = mapped_column(String(20))
    scope: Mapped[dict] = mapped_column(JSONB(), default=dict)
    input_version: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(20), default="pending")
    progress: Mapped[int] = mapped_column(Integer, default=0)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
