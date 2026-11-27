"""Offline rotation. Stop API/workers, back up DB, set OLD_/NEW_USER_MODEL_MASTER_KEY.

All rows must decrypt before any change is committed. No keys are printed.
"""

import asyncio
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from cryptography.fernet import Fernet
from sqlalchemy import select
from app.core.database import async_session_factory, engine
from app.models.user_model_config import UserModelConfig


async def main():
    old = Fernet(os.environ["OLD_USER_MODEL_MASTER_KEY"].encode())
    new = Fernet(os.environ["NEW_USER_MODEL_MASTER_KEY"].encode())
    try:
        async with async_session_factory() as db:
            rows = list(
                await db.scalars(
                    select(UserModelConfig).where(
                        UserModelConfig.encrypted_key.is_not(None)
                    )
                )
            )
            replacements = [
                new.encrypt(old.decrypt(row.encrypted_key.encode())).decode()
                for row in rows
            ]
            for row, value in zip(rows, replacements):
                row.encrypted_key = value
                row.version += 1
            await db.commit()
        print(
            f"Re-encrypted {len(rows)} model configurations; update USER_MODEL_MASTER_KEY before restarting services."
        )
    finally:
        await engine.dispose()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception:
        raise SystemExit(
            "Rotation failed; transaction rolled back. Check keys and database connection without exposing credentials."
        ) from None
