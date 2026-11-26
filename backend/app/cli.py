"""私有部署管理入口：在后端工作目录执行 python -m app.cli。"""
import argparse
import asyncio
from getpass import getpass

from app.core.database import async_session_factory, engine
from app.core.exceptions import AppException
from app.services.auth_service import AuthService


async def reset_password(email: str, password: str) -> None:
    try:
        async with async_session_factory() as db:
            await AuthService(db).reset_password(email, password)
            await db.commit()
    finally:
        await engine.dispose()


def main() -> None:
    parser = argparse.ArgumentParser(description="KnowFlow 私有部署管理")
    commands = parser.add_subparsers(dest="command", required=True)
    reset = commands.add_parser("reset-password", help="重置指定邮箱的密码并使旧会话失效")
    reset.add_argument("--email", required=True, help="已注册的用户邮箱")
    args = parser.parse_args()
    try:
        password = getpass("新密码：")
        if password != getpass("再次输入新密码："):
            parser.exit(1, "两次密码不一致，未修改。\n")
        asyncio.run(reset_password(args.email.strip(), password))
    except (AppException, EOFError, KeyboardInterrupt) as error:
        parser.exit(1, f"未完成重置：{error}\n")
    print("密码已重置，旧登录会话已失效。请通知用户登录后在设置中修改密码。")


if __name__ == "__main__":
    main()
