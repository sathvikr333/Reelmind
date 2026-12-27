from datetime import date, datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base

REVIEW_MAX_LENGTH = 5000  # characters; schemas.py and the frontend use the same limit
DISPLAY_NAME_MAX = 50
BIO_MAX = 300


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        # Usernames are unique IGNORING CASE ("Alice" vs "alice"), enforced by
        # the database itself (an index on lower(username)), so two sign-ups
        # racing each other can't both win. It also makes the case-insensitive
        # lookup for /users/{username} an index lookup instead of a full scan.
        Index("users_username_lower_key", func.lower(Column("username", String)), unique=True),
        CheckConstraint(f"char_length(display_name) <= {DISPLAY_NAME_MAX}", name="users_display_name_length"),
        CheckConstraint(f"char_length(bio) <= {BIO_MAX}", name="users_bio_length"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(unique=True)
    email: Mapped[str] = mapped_column(unique=True)
    password_hash: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # Public profile text (optional).
    display_name: Mapped[str | None]
    bio: Mapped[str | None]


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
    # Table-level rules go here. Becomes CHECK (runtime_minutes > 0) in the migration.
    __table_args__ = (
        CheckConstraint("runtime_minutes > 0", name="movies_runtime_positive"),
        CheckConstraint("vote_count >= 0", name="movies_vote_count_not_negative"),
        CheckConstraint(
            "rating_count >= 0 AND rating_sum >= 0 AND review_count >= 0 AND like_count >= 0 AND dislike_count >= 0",
            name="movies_counters_not_negative",
        ),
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

    # ReelMind's OWN community numbers (TMDB's are vote_average/vote_count).
    # Stored on the film instead of counted on every page view: a film page
    # or a list of 60 films would otherwise run COUNT/AVG over the ratings
    # table each time. Database TRIGGERS on ratings/reviews/movie_reactions
    # keep them right (see migration 6), so no code path can forget, not even
    # an ON DELETE CASCADE when a user deletes their account.
    rating_count: Mapped[int] = mapped_column(server_default="0")
    rating_sum: Mapped[int] = mapped_column(BigInteger, server_default="0")  # average = sum / count
    review_count: Mapped[int] = mapped_column(server_default="0")
    like_count: Mapped[int] = mapped_column(server_default="0")
    dislike_count: Mapped[int] = mapped_column(server_default="0")

    @property
    def rating_avg(self) -> float | None:
        """Average ReelMind rating (1-10), or None before anyone has rated."""
        return round(self.rating_sum / self.rating_count, 2) if self.rating_count else None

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
        # A film's rating histogram (how many 1s, 2s, ... 10s) is read from
        # this index alone (an "index-only scan"), never the table.
        Index("ratings_movie_rating_idx", "movie_id", "rating"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    movie_id: Mapped[int] = mapped_column(ForeignKey("movies.id", ondelete="CASCADE"))
    rating: Mapped[int] = mapped_column(SmallInteger)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # onupdate: SQLAlchemy sets this to now() every time it UPDATEs the row.
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class Review(Base):
    __tablename__ = "reviews"
    __table_args__ = (
        UniqueConstraint("user_id", "movie_id", name="reviews_user_movie_unique"),
        CheckConstraint(f"char_length(body) BETWEEN 1 AND {REVIEW_MAX_LENGTH}", name="reviews_body_length"),
        # "This film's reviews, newest first, the next page after X": the
        # index has them in exactly that order (keyset pagination, see
        # routers/reviews.py), so a page costs the same at review 20 or 2M.
        Index("reviews_movie_created_idx", "movie_id", "created_at", "id"),
        # The same for "this user's reviews, newest first" (profile page).
        Index("reviews_user_created_idx", "user_id", "created_at", "id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    movie_id: Mapped[int] = mapped_column(ForeignKey("movies.id", ondelete="CASCADE"))
    body: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class MovieReaction(Base):
    """A thumbs up (+1) or thumbs down (-1) on a film. One per user per film:
    the primary key is the pair, so a second click can only change it."""

    __tablename__ = "movie_reactions"
    __table_args__ = (CheckConstraint("value IN (-1, 1)", name="movie_reactions_value"),)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    movie_id: Mapped[int] = mapped_column(ForeignKey("movies.id", ondelete="CASCADE"), primary_key=True, index=True)
    value: Mapped[int] = mapped_column(SmallInteger)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class RateLimitHit(Base):
    """Counters for rate limiting (e.g. failed logins), one row per key per
    time window. In Postgres rather than in the API's memory so that every
    API process (and every server) shares the same counts. At large scale
    this moves to Redis; the interface in app/ratelimit.py stays the same."""

    __tablename__ = "rate_limit_hits"

    key: Mapped[str] = mapped_column(primary_key=True)  # e.g. "login:ip:203.0.113.7"
    window_start: Mapped[datetime] = mapped_column(DateTime(timezone=True), primary_key=True)
    hits: Mapped[int]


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
    # can appear many times.
    __table_args__ = (
        # "This user's diary, newest first" (keyset pages on watched_on, id)
        # and the stats, which always filter by user and group by date.
        Index("diary_user_watched_idx", "user_id", "watched_on", "id"),
        # "Has this user logged this film before?" (rewatch flag, film page).
        Index("diary_user_movie_idx", "user_id", "movie_id"),
        CheckConstraint("watched_on >= DATE '1870-01-01'", name="diary_watched_on_sane"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    movie_id: Mapped[int] = mapped_column(ForeignKey("movies.id", ondelete="CASCADE"))
    watched_on: Mapped[date]  # DATE: a calendar day, no time
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
