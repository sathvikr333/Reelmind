"""seed the TMDB genres

Films store their genres as links to this table. It used to be filled only by
the optional seed script, so on a new database films were saved WITHOUT
genres until someone ran it. Films already saved without genres are repaired
by scripts/repair_genres.py (that needs TMDB, so it can't be a migration).

Revision ID: b7c1f0a92d34
Revises: 5d5049a2e691
Create Date: 2026-12-27 20:10:00.000000

"""

from collections.abc import Sequence

from alembic import op

revision: str = "b7c1f0a92d34"
down_revision: str | Sequence[str] | None = "5d5049a2e691"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# https://api.themoviedb.org/3/genre/movie/list
GENRES = {
    28: "Action",
    12: "Adventure",
    16: "Animation",
    35: "Comedy",
    80: "Crime",
    99: "Documentary",
    18: "Drama",
    10751: "Family",
    14: "Fantasy",
    36: "History",
    27: "Horror",
    10402: "Music",
    9648: "Mystery",
    10749: "Romance",
    878: "Science Fiction",
    10770: "TV Movie",
    53: "Thriller",
    10752: "War",
    37: "Western",
}


def upgrade() -> None:
    values = ", ".join(f"('{name}', {tmdb_id})" for tmdb_id, name in GENRES.items())
    # Both columns are unique. DO NOTHING leaves rows the seed script made.
    op.execute(f"INSERT INTO genres (name, tmdb_id) VALUES {values} ON CONFLICT DO NOTHING")  # noqa: S608
    # A genre stored before tmdb_id existed: give it its id.
    for tmdb_id, name in GENRES.items():
        op.execute(f"UPDATE genres SET tmdb_id = {tmdb_id} WHERE name = '{name}' AND tmdb_id IS NULL")  # noqa: S608


def downgrade() -> None:
    """Nothing to undo: films may be using these genres."""
