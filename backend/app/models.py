from datetime import date, datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(unique=True)
    email: Mapped[str] = mapped_column(unique=True)
    password_hash: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class RefreshToken(Base):
    """One "stay signed in" session per row (one per browser/device).

    Only a SHA-256 hash of the token is stored. Using a token revokes it and
    issues a new one (rotation). If a REVOKED token is used again, someone
    has a copy that shouldn't exist, so all the user's tokens are revoked.
    """

    __tablename__ = "refresh_tokens"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Movie(Base):
    __tablename__ = "movies"
    # Table-level rules go here. Same as CHECK (runtime_minutes > 0) in schema.sql.
    __table_args__ = (
        CheckConstraint("runtime_minutes > 0", name="movies_runtime_positive"),
        CheckConstraint("vote_count >= 0", name="movies_vote_count_not_negative"),
        # Trigram index (pg_trgm): makes title ILIKE '%dune%' fast on a large
        # table. A normal B-tree index can't help with a leading wildcard.
        Index(
            "ix_movies_title_trgm",
            "title",
            postgresql_using="gin",
            postgresql_ops={"title": "gin_trgm_ops"},
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    tmdb_id: Mapped[int] = mapped_column(unique=True)
    title: Mapped[str]
    # "| None" = the column may be empty (no NOT NULL in the schema).
    overview: Mapped[str | None]
    release_year: Mapped[int | None]
    # Full date: "newest" needs more than a year, and "upcoming" needs to
    # compare with today. release_year stays for cheap year filters.
    release_date: Mapped[date | None]
    runtime_minutes: Mapped[int | None]
    poster_path: Mapped[str | None]
    backdrop_path: Mapped[str | None]
    popularity: Mapped[float | None]
    vote_average: Mapped[float | None]
    # How many TMDB users voted. A 10.0 from 2 votes means little, so
    # "top rated" needs this to ignore films with too few votes.
    vote_count: Mapped[int | None]
    # TMDB's one-line tagline ("Your mind is the scene of the crime.").
    tagline: Mapped[str | None]
    director: Mapped[str | None]
    # Top-billed actors' names, in billing order. A Postgres ARRAY keeps the
    # MVP simple; a people table would be needed for "films with this actor".
    top_cast: Mapped[list[str]] = mapped_column(ARRAY(String), server_default="{}")
    trailer_key: Mapped[str | None]  # YouTube video id
    # NULL = only the summary from a TMDB list or search is stored (title,
    # poster, year, rating). The full details (runtime, cast, director,
    # trailer) are fetched the first time someone opens the film.
    details_fetched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # Not a column: a Python-side shortcut through the link table, so
    # movie.genres gives Genre objects. lazy="selectin" loads the genres of
    # a whole page of films in ONE extra query (avoids the "N+1" problem:
    # one query per film). viewonly: links are written via MovieGenre.
    genres: Mapped[list["Genre"]] = relationship(
        secondary="movie_genres", lazy="selectin", viewonly=True, order_by="Genre.name"
    )


class Genre(Base):
    __tablename__ = "genres"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(unique=True)
    # TMDB's id for the genre: search results only give genre ids, not names.
    tmdb_id: Mapped[int | None] = mapped_column(unique=True)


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

