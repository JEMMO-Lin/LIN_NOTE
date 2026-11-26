"""账户密码操作；HTTP 与服务器管理命令共享同一业务实现。"""
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundError, ValidationError
from app.core.security import BCRYPT_MAX_PASSWORD_LENGTH, hash_password, verify_password
from app.infrastructure.repositories.user_repository import UserRepository
from app.models.user import User


class AuthService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def change_password(
        self, user_id: str, current_password: str, new_password: str
    ) -> None:
        user = await self.db.get(User, user_id)
        if user is None:
            raise NotFoundError("用户不存在")
        if not verify_password(current_password, user.hashed_password):
            raise ValidationError("当前密码不正确")
        await self._set_password(user, new_password)

    async def reset_password(self, email: str, new_password: str) -> None:
        user = await UserRepository(self.db).get_by_email(email)
        if user is None:
            raise NotFoundError("该邮箱尚未注册")
        await self._set_password(user, new_password)

    async def _set_password(self, user: User, password: str) -> None:
        if len(password) < 6 or len(password.encode("utf-8")) > BCRYPT_MAX_PASSWORD_LENGTH:
            raise ValidationError("密码至少 6 个字符，UTF-8 编码不超过 72 字节")
        user.hashed_password = hash_password(password)
        user.token_version += 1
        await self.db.flush()
