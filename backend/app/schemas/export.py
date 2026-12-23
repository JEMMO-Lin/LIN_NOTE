from typing import Literal
from pydantic import BaseModel, Field, field_validator, model_validator

ExportFormat = Literal["json", "markdown", "clean_markdown", "full_notes"]


class ExportRequest(BaseModel):
    kb_ids: list[str] = Field(min_length=1, max_length=100)
    format: ExportFormat = "json"
    include_original: bool = False
    include_history: bool = False
    include_summaries: bool = True
    include_wiki: bool = False
    include_sources: bool = False
    include_tags: bool = False
    topic_ids: dict[str, list[str]] | None = None

    @field_validator("topic_ids")
    @classmethod
    def validate_topic_ids(cls, value):
        if value is None:
            return None
        if not value:
            raise ValueError("章节范围不能为空；整库导出请省略 topic_ids")
        cleaned: dict[str, list[str]] = {}
        for kb_id, ids in value.items():
            unique = list(dict.fromkeys(str(item).strip() for item in ids if str(item).strip()))
            if not unique:
                raise ValueError("所选章节范围不能为空，不能回退为整库")
            if len(unique) > 1000:
                raise ValueError("单个知识库最多选择 1000 个章节")
            cleaned[str(kb_id)] = unique
        return cleaned

    @model_validator(mode="after")
    def validate_topic_scope(self):
        if self.topic_ids is None:
            return self
        if self.format not in ("clean_markdown", "full_notes"):
            raise ValueError("章节范围仅适用于学习笔记导出模式")
        if any(kb_id not in self.kb_ids for kb_id in self.topic_ids):
            raise ValueError("章节范围只能指定所选知识库")
        return self
