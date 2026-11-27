from typing import Literal
from pydantic import BaseModel, Field


class ExportRequest(BaseModel):
    kb_ids: list[str] = Field(min_length=1, max_length=100)
    format: Literal["json", "markdown"] = "json"
    include_original: bool = False
    include_history: bool = False
