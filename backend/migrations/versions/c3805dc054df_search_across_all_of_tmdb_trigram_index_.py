"""search across all of tmdb: trigram index, details_fetched_at, genre tmdb_id

Revision ID: c3805dc054df
Revises: d05795b3e87e
Create Date: 2026-12-26 13:30:09.564216

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c3805dc054df"
down_revision: str | Sequence[str] | None = "d05795b3e87e"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    # pg_trgm splits text into 3-letter pieces ("dun", "une") so a GIN index
    # can answer ILIKE '%dune%' without reading every row. Autogenerate never
    # creates extensions: added by hand. It is a "trusted" extension, so the
    # database owner may create it.
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")

    op.add_column("genres", sa.Column("tmdb_id", sa.Integer(), nullable=True))
    # Named by hand: autogenerate left it as None, which downgrade can't drop.
    op.create_unique_constraint("genres_tmdb_id_key", "genres", ["tmdb_id"])

    op.add_column("movies", sa.Column("details_fetched_at", sa.DateTime(timezone=True), nullable=True))
    # Data migration: every film stored so far came from the details
    # endpoint, so it already HAS its full details.
    op.execute("UPDATE movies SET details_fetched_at = now()")

    op.create_index(
        "ix_movies_title_trgm",
        "movies",
        ["title"],
        unique=False,
        postgresql_using="gin",
        postgresql_ops={"title": "gin_trgm_ops"},
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(
        "ix_movies_title_trgm", table_name="movies", postgresql_using="gin", postgresql_ops={"title": "gin_trgm_ops"}
    )
    op.drop_column("movies", "details_fetched_at")
    op.drop_constraint("genres_tmdb_id_key", "genres", type_="unique")
    op.drop_column("genres", "tmdb_id")
    # The extension is left installed: dropping it would break anything else
    # in this database that uses it, and leaving it is harmless.
