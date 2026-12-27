"""Pydantic schemas: the shape of the JSON the API sends and accepts.

These are NOT the database models (app/models.py). A model describes a table;
a schema describes the API's promise to the frontend. Keeping them apart means
the table can change without breaking clients, and no column (later: a user's
password_hash) can reach the JSON by accident.
"""

from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, StringConstraints, field_validator

from app.models import BIO_MAX, DISPLAY_NAME_MAX, REVIEW_MAX_LENGTH


class MovieOut(BaseModel):
    # Read values from a SQLAlchemy object's attributes, not only from a dict.
    model_config = ConfigDict(from_attributes=True)

    id: int
    tmdb_id: int
    title: str
    # "| None": the column may be NULL, so the JSON value may be null.
    overview: str | None
    release_date: date | None  # sent as "2010-07-16"
    release_year: int | None
    runtime_minutes: int | None
    poster_path: str | None
    backdrop_path: str | None
    popularity: float | None
    vote_average: float | None  # null = nobody has voted yet
    vote_count: int | None
    tagline: str | None
    director: str | None
    top_cast: list[str]  # top-billed actors, in billing order
    trailer_key: str | None  # YouTube video id
    genres: list[str]  # names, e.g. ["Action", "Drama"]
    # ReelMind's own community numbers (kept up to date by DB triggers).
    rating_avg: float | None  # 1-10; null = no ReelMind ratings yet
    rating_count: int
    review_count: int
    like_count: int
    dislike_count: int

    @field_validator("genres", mode="before")
    @classmethod
    def genre_names(cls, value: list) -> list[str]:
        # movie.genres holds Genre objects; the JSON only needs their names.
        return [g if isinstance(g, str) else g.name for g in value]


class MoviePage(BaseModel):
    """One page of films, plus what the frontend needs to page through them."""

    items: list[MovieOut]
    total: int  # films matching, across ALL pages (not just this one)
    limit: int
    offset: int


# ---------- accounts ----------

# 3-30 letters, digits or underscores: safe in URLs (/u/alice) and mentions.
Username = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9_]{3,30}$")]
# At least 8 characters; the cap stops someone sending a 10 MB "password" to
# make the server hash it (hashing is deliberately expensive).
Password = Annotated[str, Field(min_length=8, max_length=128)]


class RegisterIn(BaseModel):
    username: Username
    email: EmailStr  # validated format (email-validator)
    password: Password

    @field_validator("email")
    @classmethod
    def lowercase_email(cls, value: str) -> str:
        # Alice@Example.com and alice@example.com are one person.
        return value.lower()


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(max_length=128)

    @field_validator("email")
    @classmethod
    def lowercase_email(cls, value: str) -> str:
        return value.lower()


class UserOut(BaseModel):
    """What the API reveals about an account. No password_hash, ever."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str
    email: str
    created_at: datetime


class AuthOut(BaseModel):
    """Login/register/refresh answer. The refresh token is NOT here: it goes
    in an httpOnly cookie that JavaScript can't read."""

    access_token: str
    token_type: str = "bearer"  # noqa: S105 (a token TYPE, not a secret)
    expires_in: int  # seconds until the access token expires
    user: UserOut


# ---------- ratings, reactions, reviews ----------


class RatingIn(BaseModel):
    # Whole numbers 1-10 (the UI shows them as 0.5-5 stars). 7.5 is refused.
    rating: int = Field(ge=1, le=10, strict=True)


class ReactionIn(BaseModel):
    value: Literal["like", "dislike"]


class MovieStats(BaseModel):
    """A film's community numbers, sent back after a rating/reaction change
    so the page can update without loading the whole film again."""

    model_config = ConfigDict(from_attributes=True)

    rating_avg: float | None
    rating_count: int
    review_count: int
    like_count: int
    dislike_count: int


class RatingHistogram(BaseModel):
    counts: list[int]  # counts[0] = how many 1s, ..., counts[9] = how many 10s


# Leading/trailing spaces removed; empty after that = refused.
ReviewBody = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=REVIEW_MAX_LENGTH)]


class ReviewIn(BaseModel):
    body: ReviewBody


class ReviewOut(BaseModel):
    id: int
    movie_id: int
    body: str
    created_at: datetime
    updated_at: datetime  # differs from created_at = edited
    username: str
    # The author's CURRENT rating of the film (ratings are separate from
    # reviews, so this changes if they re-rate); null = not rated.
    author_rating: int | None


class ReviewPage(BaseModel):
    items: list[ReviewOut]
    # Opaque "continue after here" marker; null = this was the last page.
    next_cursor: str | None
    total: int


class MovieBrief(BaseModel):
    """A film in a list that only needs a title, year and poster (diary,
    a user's reviews). Lighter than MovieOut: no genres query, small JSON."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    release_year: int | None
    poster_path: str | None
    runtime_minutes: int | None


class UserReviewOut(ReviewOut):
    """A review on a profile page: also says which film it is about."""

    movie: MovieBrief


class UserReviewPage(BaseModel):
    items: list[UserReviewOut]
    next_cursor: str | None


class MyMovieState(BaseModel):
    """Everything the signed-in user has done with one film, in one request."""

    rating: int | None
    reaction: Literal["like", "dislike"] | None
    review: ReviewOut | None
    times_watched: int  # diary entries for this film (0 = never logged)
    last_watched_on: date | None


# ---------- diary ----------


class DiaryIn(BaseModel):
    movie_id: int
    watched_on: date  # a calendar day; the API refuses future dates


class DiaryEdit(BaseModel):
    watched_on: date


class DiaryEntryOut(BaseModel):
    id: int
    watched_on: date
    rewatch: bool  # an earlier entry of the same film exists
    rating: int | None  # the user's CURRENT rating of the film
    movie: MovieBrief


class DiaryPage(BaseModel):
    items: list[DiaryEntryOut]
    next_cursor: str | None


# ---------- profiles and stats ----------

DisplayName = Annotated[str, StringConstraints(strip_whitespace=True, max_length=DISPLAY_NAME_MAX)]
Bio = Annotated[str, StringConstraints(strip_whitespace=True, max_length=BIO_MAX)]


class ProfileEdit(BaseModel):
    """PATCH: only the fields sent are changed; "" clears one."""

    display_name: DisplayName | None = None
    bio: Bio | None = None


class ProfileCounts(BaseModel):
    films_watched: int
    diary_entries: int
    ratings: int
    reviews: int
    watchlist: int


class ProfileOut(BaseModel):
    """A PUBLIC profile: no email, no ids that aren't needed."""

    username: str
    display_name: str | None
    bio: str | None
    joined: datetime
    counts: ProfileCounts


class MonthCount(BaseModel):
    month: str  # "2026-03"
    entries: int


class YearCount(BaseModel):
    year: int
    entries: int
    films: int


class GenreCount(BaseModel):
    genre: str
    films: int  # distinct films of this genre (a film counts in each of its genres)


class StatsOut(BaseModel):
    """A user's numbers. `year` null = all time.

    Counting rules (Letterboxd-style, chosen for ReelMind):
    - films_watched counts each film ONCE (distinct films);
    - diary_entries and watch_minutes count EVERY watch, rewatches included;
    - a film with three genres adds one to each of the three;
    - ratings are the user's current ratings (all time; not tied to a watch).
    """

    year: int | None
    films_watched: int
    diary_entries: int
    rewatches: int
    watch_minutes: int
    entries_without_runtime: int  # watches we couldn't time (TMDB lacks the runtime)
    ratings_count: int
    average_rating: float | None
    rating_distribution: list[int]  # [count of 1s, ..., count of 10s]
    reviews_count: int
    top_genres: list[GenreCount]
    per_month: list[MonthCount]  # the 12 months of `year`, or the last 12 months
    per_year: list[YearCount]  # every year with entries, newest first
