"""Track password changes to revoke existing sessions.

Revision ID: a13b7c9d025e
Revises: f72c8e4a1d39
"""
from alembic import op
import sqlalchemy as sa

revision = "a13b7c9d025e"
down_revision = "f72c8e4a1d39"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("users") as batch_op:
        batch_op.add_column(sa.Column("token_version", sa.Integer(), server_default="0", nullable=False))


def downgrade() -> None:
    with op.batch_alter_table("users") as batch_op:
        batch_op.drop_column("token_version")
