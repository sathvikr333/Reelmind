"""add release_date and vote_count to movies

Revision ID: 0e3c1d2e9555
Revises: 530725876f4f
Create Date: 2026-12-26 12:03:28.190205

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '0e3c1d2e9555'
down_revision: Union[str, Sequence[str], None] = '530725876f4f'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    # Nullable: the 993 existing rows have no value until the seed re-runs,
    # and TMDB doesn't know the date of every film.
    op.add_column('movies', sa.Column('release_date', sa.Date(), nullable=True))
    op.add_column('movies', sa.Column('vote_count', sa.Integer(), nullable=True))
    # Added by hand: autogenerate does not detect CHECK constraints.
    op.create_check_constraint('movies_vote_count_not_negative', 'movies', 'vote_count >= 0')


def downgrade() -> None:
    """Downgrade schema."""
    # Reverse order of upgrade. Dropping the column would also drop its
    # CHECK, but being explicit keeps the two functions mirror images.
    op.drop_constraint('movies_vote_count_not_negative', 'movies', type_='check')
    op.drop_column('movies', 'vote_count')
    op.drop_column('movies', 'release_date')
