"""feature flags, and undoing a deletion

Revision ID: f27a9c51d0b8
Revises: e81f4b2a6c37
Create Date: 2026-12-28 22:20:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "f27a9c51d0b8"
down_revision: str | Sequence[str] | None = "e81f4b2a6c37"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "feature_flags",
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("percent", sa.SmallInteger(), server_default="100", nullable=False),
        sa.Column("user_ids", postgresql.ARRAY(sa.Integer()), server_default="{}", nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("percent BETWEEN 0 AND 100", name="feature_flags_percent_check"),
        sa.PrimaryKeyConstraint("name"),
    )
    op.create_table(
        "deleted_items",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("data", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_deleted_items_user_id"), "deleted_items", ["user_id"])
    op.create_index(op.f("ix_deleted_items_deleted_at"), "deleted_items", ["deleted_at"])


def downgrade() -> None:
    op.drop_table("deleted_items")
    op.drop_table("feature_flags")
