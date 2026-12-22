from datetime import date, datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(unique=True)
    email: Mapped[str] = mapped_column(unique=True)
    password_hash: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Movie(Base):
    __tablename__ = "movies"
    # Table-level rules go here. Same as CHECK (runtime_minutes > 0) in schema.sql.
    __table_args__ = (CheckConstraint("runtime_minutes > 0", name="movies_runtime_positive"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    tmdb_id: Mapped[int] = mapped_column(unique=True)
    title: Mapped[str]
    # "| None" = the column may be empty (no NOT NULL in the schema).
    overview: Mapped[str | None]
    release_year: Mapped[int | None]
    runtime_minutes: Mapped[int | None]
    poster_path: Mapped[str | None]
    backdrop_path: Mapped[str | None]
    popularity: Mapped[float | None]
    vote_average: Mapped[float | None]

class Genre(Base):
    __tablename__ = "genres"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(unique =True)


class MovieGenre(Base):
    """Link table: which genres each movie has (many-to-many)."""

    __tablename__ = "movie_genres"

    # ForeignKey("table.column") = this value must exist in that table.
    # ondelete="CASCADE" = delete the link when the movie/genre is deleted.
    # primary_key on BOTH columns = the pair (movie, genre) is the key,
    # so the same movie cannot get the same genre twice.
    movie_id: Mapped[int] = mapped_column(ForeignKey("movies.id", ondelete="CASCADE"), primary_key=True)
    genre_id: Mapped[int] = mapped_column(ForeignKey("genres.id", ondelete="CASCADE"), primary_key=True)


class Rating(Base):
    __tablename__ = "ratings"
    __table_args__ = (
        CheckConstraint("rating BETWEEN 1 AND 10", name="ratings_rating_range"),
        # One rating per user per movie. Changing your rating = UPDATE, not a new row.
        UniqueConstraint("user_id", "movie_id", name="ratings_user_movie_unique"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    movie_id: Mapped[int] = mapped_column(ForeignKey("movies.id", ondelete="CASCADE"))
    rating: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # onupdate: SQLAlchemy sets this to now() every time it UPDATEs the row.
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class Review(Base):
    __tablename__ = "reviews"
    __table_args__ = (UniqueConstraint("user_id", "movie_id", name="reviews_user_movie_unique"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    movie_id: Mapped[int] = mapped_column(ForeignKey("movies.id", ondelete="CASCADE"))
    body: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class WatchlistItem(Base):
    __tablename__ = "watchlist"
    __table_args__ = (UniqueConstraint("user_id", "movie_id", name="watchlist_user_movie_unique"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    movie_id: Mapped[int] = mapped_column(ForeignKey("movies.id", ondelete="CASCADE"))
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class DiaryEntry(Base):
    __tablename__ = "diary"
    # No UniqueConstraint: rewatching a film is allowed, so the same user/movie
    # can appear many times. The index speeds up "my diary, newest first" and
    # the monthly analytics, which always filter by user and sort/group by date.
    __table_args__ = (Index("diary_user_watched_idx", "user_id", "watched_on"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    movie_id: Mapped[int] = mapped_column(ForeignKey("movies.id", ondelete="CASCADE"))
    watched_on: Mapped[date]  # DATE: a calendar day, no time
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

