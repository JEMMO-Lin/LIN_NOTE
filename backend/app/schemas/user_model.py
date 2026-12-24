from typing import Literal
from pydantic import BaseModel, Field, SecretStr, field_validator

ProviderName = Literal["openai", "anthropic", "custom", "deepseek", "moonshot", "qwen"]


class ModelConfigCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    provider: ProviderName
    model: str = Field(min_length=1, max_length=150)
    base_url: str = Field(default="", max_length=500)
    api_key: SecretStr = Field(default=SecretStr(""), repr=False)
    enabled: bool = True
    set_default: bool = True

    @field_validator("name", "model")
    @classmethod
    def nonblank(cls, value):
        if not value.strip():
            raise ValueError("名称和模型不能为空")
        return value.strip()


class ModelConfigUpdate(ModelConfigCreate):
    expected_version: int = Field(ge=0)
    set_default: bool = False


class ModelConfigTest(BaseModel):
    provider: ProviderName
    model: str = Field(min_length=1, max_length=150)
    base_url: str = Field(default="", max_length=500)
    api_key: SecretStr = Field(default=SecretStr(""), repr=False)
    config_id: str | None = None

    @field_validator("model")
    @classmethod
    def nonblank_model(cls, value):
        if not value.strip():
            raise ValueError("模型名称不能为空")
        return value.strip()


class ModelSelection(BaseModel):
    config_id: str  # deployment | none | owned config ID
