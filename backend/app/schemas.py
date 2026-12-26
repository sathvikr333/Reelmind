"""Pydantic schemas: the shape of the JSON the API sends and accepts.

These are NOT the database models (app/models.py). A model describes a table;
a schema describes the API's promise to the frontend. Keeping them apart means
the table can change without breaking clients, and no column (later: a user's
password_hash) can reach the JSON by accident.
"""

from datetime import date, datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, EmailStr, Field, StringConstraints, field_validator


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
    token_type: str = "bearer"
    expires_in: int  # seconds until the access token expires
    user: UserOut
