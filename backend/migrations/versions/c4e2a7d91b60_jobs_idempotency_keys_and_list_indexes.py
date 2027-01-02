"""jobs, idempotency keys and indexes for the film lists

Only adds: two tables, one function and some indexes. The previous version of
the API works on this schema, so a deploy can be rolled back without touching
the database. (CREATE INDEX blocks writes to `movies` while it runs: well
under a second for our few thousand films. On a table with millions of rows
it would have to be CREATE INDEX CONCURRENTLY.)

Revision ID: c4e2a7d91b60
Revises: b7c1f0a92d34
Create Date: 2026-12-28 21:40:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "c4e2a7d91b60"
down_revision: str | Sequence[str] | None = "b7c1f0a92d34"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

MOVIE_INDEXES = {
    # One per way to sort the film lists, in the query's own order.
    "ix_movies_popular": "(popularity DESC NULLS LAST, id)",
    "ix_movies_top_rated": "(vote_average DESC NULLS LAST, id) WHERE vote_count >= 200",
    "ix_movies_newest": "(release_date DESC NULLS LAST, id) WHERE popularity >= 3",
    "ix_movies_upcoming": "(release_date, id) WHERE popularity >= 3",
    # Search: the title had one already, but a search also looks at these two.
    "ix_movies_director_trgm": "USING gin (director gin_trgm_ops)",
    "ix_movies_cast_trgm": "USING gin (movie_cast_text(top_cast) gin_trgm_ops)",
}


def upgrade() -> None:
    op.create_table(
        "idempotency_keys",
        sa.Column("user_id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("key", sa.Uuid(), nullable=False),
        sa.Column("request_hash", sa.String(), nullable=False),
        sa.Column("resource_id", sa.BigInteger(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("user_id", "key"),
    )
    op.create_index("ix_idempotency_keys_created_at", "idempotency_keys", ["created_at"])
    op.create_table(
        "jobs",
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("payload", postgresql.JSONB(), server_default="{}", nullable=False),
        sa.Column("run_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("attempts", sa.Integer(), server_default="0", nullable=False),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("failed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_jobs_waiting", "jobs", ["run_at", "id"], postgresql_where=sa.text("failed_at IS NULL"))
    # An index may only use a function that always gives the same answer.
    # array_to_string isn't marked so (for some types it depends on settings);
    # for plain text it is, and this says so.
    op.execute(
        "CREATE FUNCTION movie_cast_text(names varchar[]) RETURNS text "
        "LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT pg_catalog.array_to_string(names, ' ') $$"
    )
    for name, definition in MOVIE_INDEXES.items():
        op.execute(f"CREATE INDEX {name} ON movies {definition}")
    op.create_index("ix_group_events_created_at", "group_events", ["created_at"])
    op.create_index("ix_notifications_created_at", "notifications", ["created_at"])


def downgrade() -> None:
    op.drop_index("ix_notifications_created_at", table_name="notifications")
    op.drop_index("ix_group_events_created_at", table_name="group_events")
    for name in reversed(MOVIE_INDEXES):
        op.execute(f"DROP INDEX {name}")
    op.execute("DROP FUNCTION movie_cast_text(varchar[])")
    op.drop_table("jobs")
    op.drop_table("idempotency_keys")
