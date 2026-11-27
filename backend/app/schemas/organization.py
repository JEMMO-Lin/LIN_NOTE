"""Validated organization commands; optimistic versions belong to the KB tree."""
from typing import Literal
from datetime import datetime
from uuid import UUID
from pydantic import BaseModel, Field, field_validator, model_validator


class TopicCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=2000)
    parent_id: str | None = None
    position: int = Field(default=0, ge=0)
    expected_version: int = Field(ge=0)

    @field_validator("name")
    @classmethod
    def nonblank(cls, value):
        if not value.strip():
            raise ValueError("主题名称不能为空")
        return value.strip()


class TopicUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=2000)
    parent_id: str | None = None
    position: int | None = Field(default=None, ge=0)
    protected: bool | None = None
    expected_version: int = Field(ge=0)

    @field_validator("name")
    @classmethod
    def nonblank(cls, value):
        return TopicCreate.nonblank(value) if value is not None else None


class TopicMerge(BaseModel):
    target_id: str
    expected_version: int = Field(ge=0)


class PointPlacement(BaseModel):
    topic_id: str | None
    is_primary: bool = True
    expected_version: int = Field(ge=0)
    expected_target_version: int | None = Field(default=None, ge=0)


class OrganizationRequest(BaseModel):
    request_key: str = Field(min_length=1, max_length=100)
    expected_version: int = Field(ge=0)
    kind: Literal["generate", "classify", "summary"]
    topic_id: str | None = None
    content_id: str | None = None


class TagAliasCreate(BaseModel):
    name: str = Field(min_length=1, max_length=50)


class TopicOut(BaseModel):
    model_config = {"from_attributes": True}
    id: UUID
    kb_id: UUID
    parent_id: UUID | None
    name: str
    description: str
    position: int
    origin: str
    protected: bool
    created_at: datetime
    updated_at: datetime


class ProposedNode(BaseModel):
    key: str = Field(min_length=1, max_length=100)
    parent_key: str | None = None
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=2000)


class ProposedPlacement(BaseModel):
    point_id: str
    topic_key: str
    primary: bool = True
    ambiguous: bool = True
    confidence: float | None = Field(default=None, ge=0, le=1)
    reason: str = Field(default="", max_length=2000)


class TreeProposal(BaseModel):
    nodes: list[ProposedNode] = Field(default_factory=list, max_length=1000)
    placements: list[ProposedPlacement] = Field(default_factory=list, max_length=10000)

    @model_validator(mode="after")
    def unique_assignments(self):
        keys = [node.key for node in self.nodes]
        if len(keys) != len(set(keys)):
            raise ValueError("建议节点标识必须唯一")
        placements, primaries = set(), set()
        for item in self.placements:
            key = (item.point_id, item.topic_key)
            if key in placements:
                raise ValueError("同一知识点位置不能重复")
            placements.add(key)
            if item.primary:
                if item.point_id in primaries:
                    raise ValueError("知识点最多一个主要位置")
                primaries.add(item.point_id)
        return self


class SummaryProposal(BaseModel):
    body: str = Field(min_length=1, max_length=24000)
    cited_point_ids: list[str] = Field(min_length=1, max_length=40)

    @field_validator("body")
    @classmethod
    def nonblank(cls, value):
        if not value.strip():
            raise ValueError("综述正文不能为空")
        return value.strip()
