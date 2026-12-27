"""Profiles, member search, and what people share on their profile.

What a visitor gets depends on the owner's privacy settings, checked here on
the server (app/privacy.py) for every request. The response models are the
allow-list of what can ever leave: no email, no ids.
"""

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import case, distinct, exists, func, or_, select, tuple_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import pagination, ratelimit
from app.database import get_db
from app.deps import get_current_user, get_optional_user
from app.models import Block, Connection, DiaryEntry, Movie, Rating, Review, User, WatchlistItem
from app.observability import security_event
from app.people import find_person, open_section, pair, relationship
from app.privacy import SECTIONS, blocked, can_see, share_a_connection
from app.routers.movies import escape_like
from app.routers.reviews import review_query, to_out
from app.schemas import (
    FoundPerson,
    MovieBrief,
    MovieOut,
    PeoplePage,
    PersonOut,
    ProfileCounts,
    ProfileEdit,
    ProfileOut,
    StatsOut,
    UserOut,
    UserRatingOut,
    UserRatingPage,
    UserReviewOut,
    UserReviewPage,
    avatar_url,
)
from app.stats import user_stats

router = APIRouter(tags=["users"])

SEARCHES = ratelimit.Limit("people_search:user", 120, 10 * 60)
# Every link to a profile holds the username, so it shouldn't change all day.
RENAMES = ratelimit.Limit("rename:user", 5, 24 * 60 * 60)
DECLINED_COOLDOWN_DAYS = 30  # how long a declined person must wait before asking again


def may_request(viewer_id: int, other: User, row: Connection | None):
    """SQL: may the viewer send this person a connection request?"""
    if viewer_id == other.id or other.connect_from == "nobody":
        return False
    if row is not None and (
        row.status != "declined"
        or (row.requested_by == viewer_id and (datetime.now(UTC) - row.responded_at).days < DECLINED_COOLDOWN_DAYS)
    ):
        return False
    return True if other.connect_from == "everyone" else select(share_a_connection(viewer_id, other.id))


def can_request(db: Session, viewer_id: int, other: User, row: Connection | None) -> bool:
    answer = may_request(viewer_id, other, row)
    return answer if isinstance(answer, bool) else bool(db.scalar(answer))


@router.get("/users", response_model=list[FoundPerson])
def search_people(
    q: str = Query(min_length=2, max_length=50),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Members whose username or name contains the text. Only people who allow
    being found, and never anyone you blocked or who blocked you."""
    ratelimit.enforce(db, SEARCHES, user.id)
    text = q.strip().lstrip("@").strip()
    if len(text) < 2:
        return []  # "  " or "@@" would otherwise match everyone
    pattern = f"%{escape_like(text)}%"
    rows = db.execute(
        select(User, Connection)
        .outerjoin(
            Connection,
            or_(
                (Connection.user_low_id == user.id) & (Connection.user_high_id == User.id),
                (Connection.user_high_id == user.id) & (Connection.user_low_id == User.id),
            ),
        )
        .where(
            User.discoverable,
            User.id != user.id,
            ~blocked(user.id, User.id),
            or_(User.username.ilike(pattern, escape="\\"), User.display_name.ilike(pattern, escape="\\")),
        )
        # The exact username first, then the shortest (closest) match.
        .order_by(
            case((func.lower(User.username) == text.lower(), 0), else_=1), func.char_length(User.username), User.id
        )
        .limit(20)
    ).all()
    return [
        FoundPerson(**PersonOut.of(person).model_dump(), relationship=relationship(user.id, person.id, row))
        for person, row in rows
    ]


@router.patch("/users/me", response_model=UserOut)
def edit_profile(body: ProfileEdit, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Change your username, display name and/or bio. "" clears the last two.

    There is no user id in the request: the row that changes is always the
    caller's own. Fields that aren't in ProfileEdit are ignored."""
    changes = {field: getattr(body, field) or None for field in body.model_fields_set}  # only what was sent
    username = changes.pop("username", None)
    if username and username != user.username:
        rename(db, user, username)
    for field, value in changes.items():
        setattr(user, field, value)
    try:
        db.commit()
    except IntegrityError as error:
        # Someone took the name in the same instant: the UNIQUE index decides.
        db.rollback()
        raise username_taken() from error
    return user


def username_taken() -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, "That username is taken.")


def rename(db: Session, user: User, username: str) -> None:
    """Sessions survive this: tokens name the account by id. The caller commits."""
    if ratelimit.hit(db, RENAMES, str(user.id)) > RENAMES.max_hits:
        db.commit()
        raise ratelimit.too_many(RENAMES)
    # Compared ignoring case; only changing your own capitals is fine.
    if db.scalar(select(User.id).where(func.lower(User.username) == username.lower(), User.id != user.id)):
        db.commit()  # the try counts, or this would be a way to list usernames
        raise username_taken()
    user.username = username
    security_event("username_changed", user_id=user.id)


@router.get("/users/{username}", response_model=ProfileOut)
def profile(username: str, viewer: User | None = Depends(get_optional_user), db: Session = Depends(get_db)):
    """A profile as you may see it. A closed one still answers 200 with the
    name and picture (they are on the person's reviews and requests anyway),
    so you can ask to connect."""
    user = find_person(db, viewer, username)
    allowed = can_see(db, viewer, user, "profile", *SECTIONS)
    is_open = allowed.pop("profile")

    row = db.get(Connection, pair(viewer.id, user.id)) if viewer and viewer.id != user.id else None
    person = {
        "username": user.username,
        "display_name": user.display_name,
        "avatar_url": avatar_url(user.avatar_key),
        "restricted": not is_open,
        "visible": allowed,
        "relationship": relationship(viewer.id, user.id, row) if viewer else None,
        "can_connect": can_request(db, viewer.id, user, row) if viewer else False,
    }

    def count(section, what, table, *where):
        """A count as a subquery, or NULL if that section is closed."""
        return select(what).select_from(table).where(*where).scalar_subquery() if allowed[section] else None

    all_rows = func.count()
    mine = or_(Connection.user_low_id == user.id, Connection.user_high_id == user.id)
    wanted = {
        "films_watched": count(
            "watched", func.count(distinct(DiaryEntry.movie_id)), DiaryEntry, DiaryEntry.user_id == user.id
        ),
        "diary_entries": count("watched", all_rows, DiaryEntry, DiaryEntry.user_id == user.id),
        "ratings": count("ratings", all_rows, Rating, Rating.user_id == user.id),
        "reviews": count("reviews", all_rows, Review, Review.user_id == user.id),
        "watchlist": count("watchlist", all_rows, WatchlistItem, WatchlistItem.user_id == user.id),
        "connections": count("connections", all_rows, Connection, Connection.status == "accepted", mine),
    }
    queries = {name: q for name, q in wanted.items() if q is not None}
    # All counts in ONE round trip.
    values = dict(zip(queries, db.execute(select(*queries.values())).one(), strict=True)) if queries else {}
    return ProfileOut(
        **person,
        bio=user.bio if is_open else None,
        joined=user.created_at if is_open else None,
        counts=ProfileCounts(**{name: values.get(name) for name in wanted}),
    )


@router.get("/users/{username}/reviews", response_model=UserReviewPage)
def user_reviews(
    username: str,
    limit: int = Query(20, ge=1, le=50),
    cursor: str | None = None,
    viewer: User | None = Depends(get_optional_user),
    db: Session = Depends(get_db),
):
    """Someone's reviews, newest first, each with its film."""
    user = open_section(db, viewer, username, "reviews")
    stmt = (
        review_query(viewer)
        .add_columns(Movie)
        .join(Movie, Movie.id == Review.movie_id)
        .where(Review.user_id == user.id)
    )
    if cursor:
        created, review_id = pagination.decode(cursor, datetime, int)
        stmt = stmt.where(tuple_(Review.created_at, Review.id) < tuple_(created, review_id))
    rows = db.execute(stmt.order_by(Review.created_at.desc(), Review.id.desc()).limit(limit + 1)).all()
    more = len(rows) > limit
    rows = rows[:limit]
    last = rows[-1][0] if rows else None
    return UserReviewPage(
        items=[UserReviewOut(**to_out(row).model_dump(), movie=MovieBrief.model_validate(row[4])) for row in rows],
        next_cursor=pagination.encode(last.created_at, last.id) if more and last else None,
    )


@router.get("/users/{username}/ratings", response_model=UserRatingPage)
def user_ratings(
    username: str,
    limit: int = Query(24, ge=1, le=60),
    cursor: str | None = None,
    viewer: User | None = Depends(get_optional_user),
    db: Session = Depends(get_db),
):
    """The films someone rated, most recently rated first."""
    user = open_section(db, viewer, username, "ratings")
    stmt = select(Rating, Movie).join(Movie, Movie.id == Rating.movie_id).where(Rating.user_id == user.id)
    if cursor:
        rated, rating_id = pagination.decode(cursor, datetime, int)
        stmt = stmt.where(tuple_(Rating.updated_at, Rating.id) < tuple_(rated, rating_id))
    rows = db.execute(stmt.order_by(Rating.updated_at.desc(), Rating.id.desc()).limit(limit + 1)).all()
    more = len(rows) > limit
    rows = rows[:limit]
    last = rows[-1][0] if rows else None
    return UserRatingPage(
        items=[
            UserRatingOut(rating=rating.rating, rated_at=rating.updated_at, movie=MovieBrief.model_validate(movie))
            for rating, movie in rows
        ],
        next_cursor=pagination.encode(last.updated_at, last.id) if more and last else None,
    )


@router.get("/users/{username}/watchlist", response_model=list[MovieOut])
def user_watchlist(
    username: str,
    limit: int = Query(60, ge=1, le=100),
    offset: int = Query(0, ge=0, le=100_000),
    viewer: User | None = Depends(get_optional_user),
    db: Session = Depends(get_db),
):
    """The films someone wants to see, most recently added first."""
    user = open_section(db, viewer, username, "watchlist")
    return db.scalars(
        select(Movie)
        .join(WatchlistItem, WatchlistItem.movie_id == Movie.id)
        .where(WatchlistItem.user_id == user.id)
        .order_by(WatchlistItem.added_at.desc(), WatchlistItem.id.desc())
        .limit(limit)
        .offset(offset)
    ).all()


@router.get("/users/{username}/connections", response_model=PeoplePage)
def user_connections(
    username: str,
    limit: int = Query(50, ge=1, le=100),
    cursor: str | None = None,
    viewer: User | None = Depends(get_optional_user),
    db: Session = Depends(get_db),
):
    user = open_section(db, viewer, username, "connections")
    other = case((Connection.user_low_id == user.id, Connection.user_high_id), else_=Connection.user_low_id)
    stmt = (
        select(User)
        .join(Connection, other == User.id)
        .where(
            Connection.status == "accepted",
            or_(Connection.user_low_id == user.id, Connection.user_high_id == user.id),
        )
    )
    if viewer:
        # Someone in a block with you stays invisible in other people's lists too.
        stmt = stmt.where(
            ~exists().where(
                or_(
                    (Block.blocker_id == viewer.id) & (Block.blocked_id == User.id),
                    (Block.blocker_id == User.id) & (Block.blocked_id == viewer.id),
                )
            )
        )
        if viewer.id != user.id:
            # People who opted out of being found aren't found through a friend.
            stmt = stmt.where(or_(User.discoverable, User.id == viewer.id))
    else:
        stmt = stmt.where(User.discoverable)
    if cursor:
        (after,) = pagination.decode(cursor, int)
        stmt = stmt.where(User.id > after)
    people = db.scalars(stmt.order_by(User.id).limit(limit + 1)).all()
    more = len(people) > limit
    people = people[:limit]
    return PeoplePage(
        items=[PersonOut.of(p) for p in people], next_cursor=pagination.encode(people[-1].id) if more else None
    )


@router.get("/users/{username}/stats", response_model=StatsOut)
def stats(
    username: str,
    year: int | None = Query(None, ge=1870, le=2100, description="Only this year's diary; omit for all time"),
    viewer: User | None = Depends(get_optional_user),
    db: Session = Depends(get_db),
):
    """Someone's numbers; sections they don't share with you are listed in
    `hidden` and left empty."""
    user = find_person(db, viewer, username)
    allowed = can_see(db, viewer, user, "watched", "ratings", "reviews")
    result = user_stats(db, user.id, year, today=datetime.now(UTC).date())
    result.hidden = [section for section, ok in allowed.items() if not ok]
    if not allowed["watched"]:
        result.films_watched = result.diary_entries = result.rewatches = 0
        result.watch_minutes = result.entries_without_runtime = 0
        result.top_genres, result.per_year = [], []
        for month in result.per_month:
            month.entries = 0
    if not allowed["ratings"]:
        result.ratings_count, result.average_rating, result.rating_distribution = 0, None, [0] * 10
    if not allowed["reviews"]:
        result.reviews_count = 0
    return result
