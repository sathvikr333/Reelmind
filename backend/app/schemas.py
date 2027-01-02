"""Pydantic schemas: the shape of the JSON the API sends and accepts.

These are NOT the database models (app/models.py). A model describes a table;
a schema describes the API's promise to the frontend. Keeping them apart means
the table can change without breaking clients, and no column (later: a user's
password_hash) can reach the JSON by accident.
"""

import unicodedata
import uuid
from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    EmailStr,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.models import (
    BIO_MAX,
    DISPLAY_NAME_MAX,
    GROUP_DESCRIPTION_MAX,
    GROUP_NAME_MAX,
    GROUP_NOTE_MAX,
    REVIEW_MAX_LENGTH,
)

# Letters and symbols that draw nothing: a name made of these looks empty.
_BLANK = set("\u115f\u1160\u2800\u3164\uffa0")
# Invisible, but emoji and Indian and Persian scripts need them. Between plain
# English letters they do nothing except make "ad|min" differ from "admin".
_JOINERS = set("\u200c\u200d\ufe0e\ufe0f")


def clean_name(value):
    """Take out characters nobody can see. One that reverses the text after
    it, or a zero-width space, lets a name imitate somebody else's."""
    if not isinstance(value, str):
        return value  # the type check that follows refuses it
    value = " ".join(value.split())  # line breaks and tabs become spaces
    value = "".join(c for c in value if c in _JOINERS or unicodedata.category(c) not in ("Cc", "Cf") and c != "\u034f")
    value = "".join(c for i, c in enumerate(value) if c not in _JOINERS or (i and not value[i - 1].isascii()))
    return value if any(c not in _BLANK and c not in _JOINERS and not c.isspace() for c in value) else ""


def avatar_url(key: str | None) -> str | None:
    """Path of a profile picture on this API; null = show initials."""
    return f"/media/avatars/{key}" if key else None


class PersonOut(BaseModel):
    """Someone in a list: just enough to show and link them."""

    username: str
    display_name: str | None
    avatar_url: str | None

    @classmethod
    def of(cls, user) -> "PersonOut":
        """From a User, or a row with the same three columns."""
        return cls(username=user.username, display_name=user.display_name, avatar_url=avatar_url(user.avatar_key))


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


class WatchProviderOut(BaseModel):
    """One service a film can be watched on, e.g. Netflix."""

    id: int  # TMDB's provider id
    name: str
    logo_path: str | None  # a TMDB image path
    url: str | None  # where to go on that service (see app/watch_links.py)
    # "film": the film's own page; "search": the service's search for the title.
    url_kind: Literal["film", "search"] | None


class WatchProvidersOut(BaseModel):
    """Where to watch one film in one country. Every key is always present."""

    region: str  # two capital letters, e.g. "IN"
    link: str | None  # TMDB's "watch" page for this film and country
    stream: list[WatchProviderOut]  # included in a subscription
    free: list[WatchProviderOut]
    ads: list[WatchProviderOut]  # free with adverts
    rent: list[WatchProviderOut]
    buy: list[WatchProviderOut]
    regions: list[str]  # countries we have providers for


# ---------- people in films ----------


class CastMemberOut(BaseModel):
    person_id: int  # TMDB's person id: opens GET /people/{id}
    name: str
    character: str | None
    profile_path: str | None  # a TMDB image path


class FilmPersonOut(BaseModel):
    """An actor's page. TMDB doesn't know everything: most can be null."""

    id: int
    name: str
    known_for: str | None  # e.g. "Acting"
    biography: str | None
    birthday: date | None
    deathday: date | None
    place_of_birth: str | None
    profile_path: str | None
    films_total: int


class PersonFilmOut(BaseModel):
    tmdb_id: int
    title: str
    release_date: date | None
    poster_path: str | None
    vote_average: float | None
    character: str | None  # several roles in one film: "Jekyll / Hyde"
    movie: MovieOut | None  # our film; null when we couldn't save it, so no link


class PersonFilmsPage(BaseModel):
    items: list[PersonFilmOut]
    next_cursor: str | None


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
    display_name: str | None = None
    avatar_url: str | None = None
    email_verified: bool = False

    @model_validator(mode="before")
    @classmethod
    def from_user(cls, user):
        if isinstance(user, dict):
            return user
        return {
            "id": user.id,
            "username": user.username,
            "email": user.email,
            "created_at": user.created_at,
            "display_name": user.display_name,
            "avatar_url": avatar_url(user.avatar_key),
            "email_verified": user.email_verified_at is not None,
        }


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
    has_spoilers: bool | None = None  # left out when editing = unchanged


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
    author_avatar_url: str | None = None
    has_spoilers: bool = False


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

DisplayName = Annotated[
    str, BeforeValidator(clean_name), StringConstraints(strip_whitespace=True, max_length=DISPLAY_NAME_MAX)
]
Bio = Annotated[str, StringConstraints(strip_whitespace=True, max_length=BIO_MAX)]


class ProfileEdit(BaseModel):
    """PATCH: only the fields sent are changed; "" clears one (not the username)."""

    username: Username | None = None
    display_name: DisplayName | None = None
    bio: Bio | None = None


class UserRatingOut(BaseModel):
    """A film someone rated, on their profile."""

    rating: int
    rated_at: datetime  # when they last changed it
    movie: MovieBrief


class UserRatingPage(BaseModel):
    items: list[UserRatingOut]
    next_cursor: str | None


class ProfileCounts(BaseModel):
    """null = that section isn't open to you."""

    films_watched: int | None
    diary_entries: int | None
    ratings: int | None
    reviews: int | None
    watchlist: int | None
    connections: int | None = None


Relationship = Literal["self", "none", "requested", "wants_to_connect", "connected"]


class ProfileOut(BaseModel):
    """A profile as THIS viewer may see it: no email, no ids."""

    username: str
    display_name: str | None
    avatar_url: str | None = None
    bio: str | None
    joined: datetime | None
    counts: ProfileCounts
    # True = the profile isn't open to you: only name and picture are filled in.
    restricted: bool = False
    visible: dict[str, bool] = {}  # section -> may you open it?
    relationship: Relationship | None = None  # null = you're not signed in
    can_connect: bool = False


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
    # Sections of this person's data that aren't open to you; their numbers
    # above are zero or empty.
    hidden: list[str] = []


# ---------- account ----------


class PasswordChange(BaseModel):
    current_password: str = Field(max_length=128)
    new_password: Password


class PasswordConfirm(BaseModel):
    """Sensitive actions ask for the password again: a borrowed, still
    signed-in laptop isn't enough."""

    password: str = Field(max_length=128)


class SessionOut(BaseModel):
    id: uuid.UUID
    device: str  # "Chrome on Windows"
    started_at: datetime
    last_active_at: datetime
    current: bool


class EmailLink(BaseModel):
    token: str = Field(min_length=20, max_length=200)


class ResetRequest(BaseModel):
    email: EmailStr

    @field_validator("email")
    @classmethod
    def lowercase_email(cls, value: str) -> str:
        return value.lower()


class ResetConfirm(EmailLink):
    new_password: Password


class Features(BaseModel):
    """What this server is configured for, so the site hides what can't work."""

    email: bool
    avatars: bool
    two_factor: bool
    # Switched on for this visitor (app/flags.py)
    sign_up: bool = True
    groups: bool = True
    reviews: bool = True
    # "staging": the site says so on every page
    environment: str = "production"


# ---------- settings ----------

Visibility = Literal["public", "connections", "private"]


class PrivacySettings(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    profile_visibility: Visibility
    watchlist_visibility: Visibility
    watched_visibility: Visibility
    ratings_visibility: Visibility
    reviews_visibility: Visibility
    connections_visibility: Visibility
    discoverable: bool
    connect_from: Literal["everyone", "mutuals", "nobody"]
    invite_from: Literal["connections", "nobody"]


class PrivacyEdit(BaseModel):
    """PATCH: only the settings sent are changed. No null, no unknown names."""

    model_config = ConfigDict(extra="forbid")

    profile_visibility: Visibility = "public"
    watchlist_visibility: Visibility = "private"
    watched_visibility: Visibility = "public"
    ratings_visibility: Visibility = "public"
    reviews_visibility: Visibility = "public"
    connections_visibility: Visibility = "connections"
    discoverable: bool = True
    connect_from: Literal["everyone", "mutuals", "nobody"] = "everyone"
    invite_from: Literal["connections", "nobody"] = "connections"


GenreName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]


class Preferences(BaseModel):
    """users.preferences. The defaults here apply to anything never set, so a
    new preference needs no migration."""

    model_config = ConfigDict(extra="ignore")

    autoplay_trailers: bool = True
    hide_spoilers: bool = True
    reduce_motion: bool = False
    theme: Literal["dark", "light", "system"] = "dark"
    favourite_genres: list[GenreName] = Field(default=[], max_length=20)
    notify_connection_request: bool = True
    notify_connection_accepted: bool = True
    notify_group_invite: bool = True
    notify_group_recommendation: bool = True
    notify_group_activity: bool = True


class PreferencesEdit(Preferences):
    """PATCH: only the preferences sent are changed."""

    model_config = ConfigDict(extra="forbid")


class SettingsOut(BaseModel):
    privacy: PrivacySettings
    preferences: Preferences


# ---------- connections ----------


class PeoplePage(BaseModel):
    items: list[PersonOut]
    next_cursor: str | None


class FoundPerson(PersonOut):
    relationship: Relationship


class RequestOut(BaseModel):
    person: PersonOut
    requested_at: datetime


class RequestsOut(BaseModel):
    incoming: list[RequestOut]
    outgoing: list[RequestOut]


class RelationshipOut(BaseModel):
    relationship: Relationship


# ---------- groups ----------

GroupName = Annotated[
    str,
    BeforeValidator(clean_name),
    StringConstraints(strip_whitespace=True, min_length=1, max_length=GROUP_NAME_MAX),
]
GroupDescription = Annotated[str, StringConstraints(strip_whitespace=True, max_length=GROUP_DESCRIPTION_MAX)]
GroupNote = Annotated[str, StringConstraints(strip_whitespace=True, max_length=GROUP_NOTE_MAX)]
Role = Literal["owner", "admin", "member"]


class GroupIn(BaseModel):
    name: GroupName
    description: GroupDescription | None = None
    visibility: Literal["public", "private"] = "private"
    cover_movie_id: int | None = None


class GroupEdit(BaseModel):
    """PATCH: only the fields sent are changed."""

    model_config = ConfigDict(extra="forbid")

    name: GroupName = "-"
    description: GroupDescription | None = None
    visibility: Literal["public", "private"] = "private"
    cover_movie_id: int | None = None


class GroupOut(BaseModel):
    id: int
    name: str
    description: str | None
    visibility: Literal["public", "private"]
    cover_path: str | None  # TMDB image path of the cover film
    cover_movie_id: int | None
    member_count: int
    my_role: Role | None  # null = not a member
    invited: bool = False
    created_at: datetime


class GroupPage(BaseModel):
    items: list[GroupOut]
    next_cursor: str | None


class MemberOut(BaseModel):
    person: PersonOut
    role: Role
    joined_at: datetime


class RoleEdit(BaseModel):
    role: Literal["admin", "member"]


class UsernameIn(BaseModel):
    username: str = Field(min_length=1, max_length=30)


class GroupInviteOut(BaseModel):
    group: GroupOut
    invited_by: PersonOut
    created_at: datetime


class SentInviteOut(BaseModel):
    person: PersonOut
    invited_by: PersonOut
    created_at: datetime


class GroupMovieIn(BaseModel):
    """What to do with this film in the group. Left out = unchanged."""

    recommended: bool | None = None
    on_watchlist: bool | None = None
    note: GroupNote | None = None


class VoteIn(BaseModel):
    value: Literal["like", "dislike"]


class GroupMovieOut(BaseModel):
    id: int
    movie: MovieBrief
    added_by: PersonOut | None  # null = account deleted, or blocked
    mine: bool
    note: str | None
    recommended: bool
    on_watchlist: bool
    likes: int
    dislikes: int
    my_vote: Literal["like", "dislike"] | None
    # The members' own ReelMind ratings, as far as they share them.
    member_rating_avg: float | None
    member_rating_count: int
    created_at: datetime


class GroupMoviePage(BaseModel):
    items: list[GroupMovieOut]
    next_cursor: str | None


class MemberOpinion(BaseModel):
    person: PersonOut
    rating: int | None
    review: str | None
    has_spoilers: bool


class GroupEventOut(BaseModel):
    id: int
    kind: str
    actor: PersonOut
    movie: MovieBrief | None
    created_at: datetime


class GroupFeed(BaseModel):
    items: list[GroupEventOut]
    next_cursor: str | None


# ---------- notifications ----------


class NotificationGroup(BaseModel):
    id: int
    name: str


class NotificationOut(BaseModel):
    id: int
    kind: str
    actor: PersonOut
    group: NotificationGroup | None
    movie: MovieBrief | None
    created_at: datetime
    read: bool


class NotificationPage(BaseModel):
    items: list[NotificationOut]
    next_cursor: str | None
    unread: int


# ---------- two-factor sign-in ----------

# A six-digit code or a recovery code, however it was typed.
SecondFactorCode = Annotated[str, Field(max_length=64)]


class TwoFactorRequired(BaseModel):
    """The password was right; now POST the ticket and a code to
    /auth/login/two-factor."""

    two_factor_required: Literal[True] = True
    ticket: str


class TwoFactorLogin(BaseModel):
    ticket: str = Field(max_length=2000)
    code: SecondFactorCode


class TwoFactorCode(BaseModel):
    code: SecondFactorCode


class TwoFactorConfirm(PasswordConfirm):
    code: SecondFactorCode


class TwoFactorStatus(BaseModel):
    available: bool  # false = this server can't switch it on
    enabled: bool
    recovery_codes_left: int


class TwoFactorSetup(BaseModel):
    secret: str  # for typing in by hand
    otpauth_uri: str
    qr_svg: str  # a data: URI, ready for <img src>


class RecoveryCodesOut(BaseModel):
    recovery_codes: list[str]  # shown this once; only hashes are kept


class TwoFactorEnabled(AuthOut):
    """The codes, and new tokens for this device (the old ones are revoked)."""

    recovery_codes: list[str]
