from pydantic import BaseModel, Field, field_validator


class FolderCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    position: int = Field(default=0, ge=0)
    auto_classify: bool = False

    @field_validator("name")
    @classmethod
    def nonblank(cls, value):
        if not value.strip():
            raise ValueError("文件夹名称不能为空")
        return value.strip()


class FolderUpdate(FolderCreate):
    expected_version: int = Field(ge=0)
