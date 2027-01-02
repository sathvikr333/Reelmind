import uuid
from datetime import date, datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    UniqueConstraint,
    Uuid,
    false,
    func,
    text,
    true,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base

REVIEW_MAX_LENGTH = 5000  # characters; schemas.py and the frontend use the same limit
DISPLAY_NAME_MAX = 50
BIO_MAX = 300
GROUP_NAME_MAX = 60
GROUP_DESCRIPTION_MAX = 500
GROUP_NOTE_MAX = 300

# Who may see something. Stored as short text with a CHECK, not a Postgres
# ENUM: adding a value later is then a simple constraint change.
VISIBILITY = ("public", "connections", "private")
CONNECT_FROM = ("everyone", "mutuals", "nobody")
INVITE_FROM = ("connections", "nobody")


def one_of(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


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
        *(
            CheckConstraint(one_of(f"{field}_visibility", VISIBILITY), name=f"users_{field}_visibility_valid")
            for field in ("profile", "watchlist", "watched", "ratings", "reviews", "connections")
        ),
        CheckConstraint(one_of("connect_from", CONNECT_FROM), name="users_connect_from_valid"),
        CheckConstraint(one_of("invite_from", INVITE_FROM), name="users_invite_from_valid"),
        # Member search ("part of a name"): trigram, like the film titles.
        # Both columns: the search looks in either, and one index alone is no help.
        Index("users_username_trgm", "username", postgresql_using="gin", postgresql_ops={"username": "gin_trgm_ops"}),
        Index(
            "users_display_name_trgm",
            "display_name",
            postgresql_using="gin",
            postgresql_ops={"display_name": "gin_trgm_ops"},
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(unique=True)
    email: Mapped[str] = mapped_column(unique=True)
    # deferred: only read when asked for. Ordinary routes may not (app/rls.py).
    password_hash: Mapped[str] = mapped_column(deferred=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # Public profile text (optional).
    display_name: Mapped[str | None]
    bio: Mapped[str | None]
    # Name of the picture in object storage; NULL = show initials. A new
    # upload gets a new random name, so browsers may cache pictures forever.
    avatar_key: Mapped[str | None]

    email_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Copied into every access token. Adding one makes all of them invalid at
    # once ("log out everywhere", password change), without a token blocklist.
    token_version: Mapped[int] = mapped_column(server_default="0")

    # --- privacy (enforced in app/privacy.py, never only in the frontend) ---
    # Defaults keep what was already public public. The CONTENTS of a
    # watchlist and the connections list are new to profiles, so they start
    # closed: nobody's data becomes visible without them choosing it.
    profile_visibility: Mapped[str] = mapped_column(server_default="public")
    watchlist_visibility: Mapped[str] = mapped_column(server_default="private")
    watched_visibility: Mapped[str] = mapped_column(server_default="public")
    ratings_visibility: Mapped[str] = mapped_column(server_default="public")
    reviews_visibility: Mapped[str] = mapped_column(server_default="public")
    connections_visibility: Mapped[str] = mapped_column(server_default="connections")
    discoverable: Mapped[bool] = mapped_column(server_default=true())  # listed in member search
    connect_from: Mapped[str] = mapped_column(server_default="everyone")
    invite_from: Mapped[str] = mapped_column(server_default="connections")

    # App and notification preferences: only read for the user themselves and
    # never filtered on, so one JSON column (validated by schemas.Preferences,
    # which also supplies the defaults) instead of a column per switch.
    preferences: Mapped[dict] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))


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
    # True = revoked because it was EXCHANGED for a new one. Only such a token
    # coming back means theft; one revoked by "log out" is just an old device.
    replaced: Mapped[bool] = mapped_column(server_default=false())
    # Every rotation makes a new row, so the session itself needs an identity:
    # all tokens descending from one sign-in share this id.
    session_id: Mapped[uuid.UUID] = mapped_column(Uuid, server_default=func.gen_random_uuid())
    session_started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    user_agent: Mapped[str | None]  # shown in "your devices"


class EmailToken(Base):
    """A link sent by email: "verify this address" or "reset my password".
    Like refresh tokens, only the hash is stored, and each works once."""

    __tablename__ = "email_tokens"
    __table_args__ = (CheckConstraint("purpose IN ('verify', 'reset')", name="email_tokens_purpose_valid"),)

    token_hash: Mapped[str] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    purpose: Mapped[str]
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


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
        # Search looks in all three, and one without an index would mean
        # reading every film. movie_cast_text() joins the names (migration
        # c4e2a7d91b60); queries must use the same function.
        Index(
            "ix_movies_director_trgm",
            "director",
            postgresql_using="gin",
            postgresql_ops={"director": "gin_trgm_ops"},
        ),
        Index(
            "ix_movies_cast_trgm",
            func.movie_cast_text(text("top_cast")).label("names"),
            postgresql_using="gin",
            postgresql_ops={"names": "gin_trgm_ops"},
        ),
        # One per way to sort, in exactly the query's order: Postgres reads the
        # first 20 from the index instead of sorting the whole table.
        Index("ix_movies_popular", text("popularity DESC NULLS LAST"), "id"),
        Index(
            "ix_movies_top_rated",
            text("vote_average DESC NULLS LAST"),
            "id",
            postgresql_where=text("vote_count >= 200"),
        ),
        Index(
            "ix_movies_newest",
            text("release_date DESC NULLS LAST"),
            "id",
            postgresql_where=text("popularity >= 3"),
        ),
        Index("ix_movies_upcoming", "release_date", "id", postgresql_where=text("popularity >= 3")),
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
    # Marked by the author; readers who hide spoilers see it blurred.
    has_spoilers: Mapped[bool] = mapped_column(server_default=false())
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


# ---------- people ----------


class Connection(Base):
    """A mutual connection between two people, or a request for one.

    ONE row per pair, smaller id first. The primary key then makes a
    duplicate impossible, even when both ask each other at the same instant,
    and the CHECK rules out connecting to yourself."""

    __tablename__ = "connections"
    __table_args__ = (
        CheckConstraint("user_low_id < user_high_id", name="connections_ordered_pair"),
        CheckConstraint("requested_by IN (user_low_id, user_high_id)", name="connections_requester_in_pair"),
        CheckConstraint("status IN ('pending', 'accepted', 'declined')", name="connections_status_valid"),
        # The primary key finds pairs by the low id; this finds them by the high one.
        Index("connections_high_low_idx", "user_high_id", "user_low_id"),
    )

    user_low_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    user_high_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    requested_by: Mapped[int]
    status: Mapped[str] = mapped_column(server_default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Block(Base):
    """`blocker` doesn't want to see or hear from `blocked`. Works both ways:
    neither sees the other's profile or activity."""

    __tablename__ = "blocks"
    __table_args__ = (CheckConstraint("blocker_id <> blocked_id", name="blocks_not_self"),)

    blocker_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    blocked_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


# ---------- groups ----------


class Group(Base):
    __tablename__ = "groups"
    __table_args__ = (
        CheckConstraint(f"char_length(name) BETWEEN 1 AND {GROUP_NAME_MAX}", name="groups_name_length"),
        CheckConstraint(f"char_length(description) <= {GROUP_DESCRIPTION_MAX}", name="groups_description_length"),
        CheckConstraint("visibility IN ('public', 'private')", name="groups_visibility_valid"),
        # "Discover groups", newest first.
        Index("groups_public_created_idx", "created_at", "id", postgresql_where=text("visibility = 'public'")),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    description: Mapped[str | None]
    visibility: Mapped[str] = mapped_column(server_default="private")
    # The cover is a film's artwork, not an upload.
    cover_movie_id: Mapped[int | None] = mapped_column(ForeignKey("movies.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class GroupMember(Base):
    __tablename__ = "group_members"
    __table_args__ = (
        CheckConstraint("role IN ('owner', 'admin', 'member')", name="group_members_role_valid"),
        # At most one owner per group, guaranteed by the database.
        Index("group_members_one_owner", "group_id", unique=True, postgresql_where=text("role = 'owner'")),
    )

    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    role: Mapped[str] = mapped_column(server_default="member")
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class GroupInvitation(Base):
    """Exists only while unanswered: accepting or declining deletes it."""

    __tablename__ = "group_invitations"

    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True)
    invitee_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    inviter_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class GroupBan(Base):
    """Removed by an admin: can't rejoin a public group without an invitation."""

    __tablename__ = "group_bans"

    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)


class GroupMovie(Base):
    """A film in a group: recommended by someone, on the shared watchlist, or
    both. One row per film per group, so it can't be added twice."""

    __tablename__ = "group_movies"
    __table_args__ = (
        UniqueConstraint("group_id", "movie_id", name="group_movies_group_movie_unique"),
        CheckConstraint(f"char_length(note) <= {GROUP_NOTE_MAX}", name="group_movies_note_length"),
        Index("group_movies_group_created_idx", "group_id", "created_at", "id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"))
    movie_id: Mapped[int] = mapped_column(ForeignKey("movies.id", ondelete="CASCADE"), index=True)
    # SET NULL: the recommendation outlives the account that made it.
    added_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    note: Mapped[str | None]
    recommended: Mapped[bool] = mapped_column(server_default=true())
    on_watchlist: Mapped[bool] = mapped_column(server_default=false())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class GroupMovieVote(Base):
    __tablename__ = "group_movie_votes"
    __table_args__ = (CheckConstraint("value IN (-1, 1)", name="group_movie_votes_value"),)

    group_movie_id: Mapped[int] = mapped_column(ForeignKey("group_movies.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    value: Mapped[int] = mapped_column(SmallInteger)


class GroupEvent(Base):
    """The group's activity feed. Actor and film are deleted with their rows."""

    __tablename__ = "group_events"
    __table_args__ = (
        CheckConstraint(
            "kind IN ('created', 'joined', 'left', 'recommended', 'watchlisted')", name="group_events_kind_valid"
        ),
        Index("group_events_group_id_idx", "group_id", "id"),
        Index("ix_group_events_created_at", "created_at"),  # for deleting old ones
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"))
    actor_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str]
    movie_id: Mapped[int | None] = mapped_column(ForeignKey("movies.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Notification(Base):
    __tablename__ = "notifications"
    __table_args__ = (
        CheckConstraint(
            "kind IN ('connection_request', 'connection_accepted', 'group_invite',"
            " 'group_recommendation', 'group_activity')",
            name="notifications_kind_valid",
        ),
        Index("notifications_user_id_idx", "user_id", "id"),
        Index("ix_notifications_created_at", "created_at"),  # for deleting old ones
        # The unread badge is asked for often: count only unread rows.
        Index("notifications_unread_idx", "user_id", postgresql_where=text("read_at IS NULL")),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    kind: Mapped[str]
    actor_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    group_id: Mapped[int | None] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), index=True)
    movie_id: Mapped[int | None] = mapped_column(ForeignKey("movies.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class FeatureFlag(Base):
    """A feature switched on or off (app/flags.py). No row = its default."""

    __tablename__ = "feature_flags"
    __table_args__ = (CheckConstraint("percent BETWEEN 0 AND 100", name="feature_flags_percent_check"),)

    name: Mapped[str] = mapped_column(primary_key=True)
    enabled: Mapped[bool]
    percent: Mapped[int] = mapped_column(SmallInteger, server_default="100")
    user_ids: Mapped[list[int]] = mapped_column(ARRAY(Integer), server_default="{}")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class DeletedItem(Base):
    """What somebody just deleted, for a few minutes (app/undo.py)."""

    __tablename__ = "deleted_items"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str]
    data: Mapped[dict] = mapped_column(JSONB)
    deleted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)


class IdempotencyKey(Base):
    """A request that must not be done twice, and what it made (app/idempotency.py).

    No foreign key to users: its insert would lock the user row, and changes to
    groups must lock the group before the user. Rows live for a day."""

    __tablename__ = "idempotency_keys"

    user_id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    key: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    request_hash: Mapped[str]
    resource_id: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)


class Job(Base):
    """Work to do after the response (app/jobs.py). Done = the row is deleted."""

    __tablename__ = "jobs"
    __table_args__ = (Index("ix_jobs_waiting", "run_at", "id", postgresql_where=text("failed_at IS NULL")),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    kind: Mapped[str]
    payload: Mapped[dict] = mapped_column(JSONB, server_default="{}")
    run_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    attempts: Mapped[int] = mapped_column(server_default="0")
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # a worker has it
    failed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # given up
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


# ---------- two-factor sign-in ----------


class TwoFactor(Base):
    """A person's authenticator secret (app/two_factor.py). Until enabled_at is
    set it is an unfinished setup, which sign-in ignores."""

    __tablename__ = "two_factor"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, autoincrement=False
    )
    secret_encrypted: Mapped[str]
    enabled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The half minute of the last code used: that one and older are refused.
    last_step: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class RecoveryCode(Base):
    """For a lost phone. Only the hash is stored; using one deletes it."""

    __tablename__ = "recovery_codes"
    __table_args__ = (UniqueConstraint("user_id", "code_hash", name="recovery_codes_user_hash_unique"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    code_hash: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
