from sqlalchemy import ForeignKey, String, false
from sqlalchemy.orm import Mapped, mapped_column
from app.models.base import Base, GUID, TimestampMixin, UUIDPrimaryKey


class Folder(Base, UUIDPrimaryKey, TimestampMixin):
    __tablename__ = "folders"
    user_id: Mapped[str] = mapped_column(
        GUID(), ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(100))
    position: Mapped[int] = mapped_column(default=0, server_default="0")
    auto_classify: Mapped[bool] = mapped_column(default=False, server_default=false())
    version: Mapped[int] = mapped_column(default=0, server_default="0")
