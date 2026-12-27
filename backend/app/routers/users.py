"""Public profiles: anyone can see a user's profile, reviews and stats.

Only what is meant to be public is in these answers (username, display
name, bio, counts...). The email and everything private stay out: the
response models (ProfileOut etc.) are the allow-list.
"""

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import and_, distinct, func, select, tuple_
from sqlalchemy.orm import Session

from app import pagination
from app.database import get_db
from app.deps import get_current_user
from app.models import DiaryEntry, Movie, Rating, Review, User, WatchlistItem
from app.schemas import (
    MovieBrief,
    ProfileCounts,
    ProfileEdit,
    ProfileOut,
    StatsOut,
    UserOut,
    UserReviewOut,
    UserReviewPage,
)
from app.stats import user_stats

router = APIRouter(tags=["users"])


def get_user_by_username(db: Session, username: str) -> User:
    # lower() on both sides matches the unique index users_username_lower_key,
    # so this is an index lookup and "Alice" finds "alice".
    user = db.scalar(select(User).where(func.lower(User.username) == username.lower()))
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such user")
    return user


def _profile(db: Session, user: User) -> ProfileOut:
    def count(stmt):
        return stmt.scalar_subquery()

    # Five counts in ONE round trip: each is a scalar subquery.
    row = db.execute(
        select(
            count(select(func.count(distinct(DiaryEntry.movie_id))).where(DiaryEntry.user_id == user.id)),
            count(select(func.count()).select_from(DiaryEntry).where(DiaryEntry.user_id == user.id)),
            count(select(func.count()).select_from(Rating).where(Rating.user_id == user.id)),
            count(select(func.count()).select_from(Review).where(Review.user_id == user.id)),
            count(select(func.count()).select_from(WatchlistItem).where(WatchlistItem.user_id == user.id)),
        )
    ).one()
    return ProfileOut(
        username=user.username,
        display_name=user.display_name,
        bio=user.bio,
        joined=user.created_at,
        counts=ProfileCounts(
            films_watched=row[0], diary_entries=row[1], ratings=row[2], reviews=row[3], watchlist=row[4]
        ),
    )


@router.patch("/users/me", response_model=UserOut)
def edit_profile(body: ProfileEdit, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Change your display name and/or bio. "" clears a field."""
    for field in body.model_fields_set:  # only what the client actually sent
        setattr(user, field, getattr(body, field) or None)
    db.commit()
    return user


@router.get("/users/{username}", response_model=ProfileOut)
def profile(username: str, db: Session = Depends(get_db)):
    return _profile(db, get_user_by_username(db, username))


@router.get("/users/{username}/reviews", response_model=UserReviewPage)
def user_reviews(
    username: str,
    limit: int = Query(20, ge=1, le=50),
    cursor: str | None = None,
    db: Session = Depends(get_db),
):
    """Someone's reviews, newest first, each with its film."""
    user = get_user_by_username(db, username)
    stmt = (
        select(Review, Rating.rating, Movie)
        .join(Movie, Movie.id == Review.movie_id)
        .outerjoin(Rating, and_(Rating.user_id == Review.user_id, Rating.movie_id == Review.movie_id))
        .where(Review.user_id == user.id)
    )
    if cursor:
        created, review_id = pagination.decode(cursor, datetime, int)
        stmt = stmt.where(tuple_(Review.created_at, Review.id) < tuple_(created, review_id))
    rows = db.execute(stmt.order_by(Review.created_at.desc(), Review.id.desc()).limit(limit + 1)).all()
    more = len(rows) > limit
    rows = rows[:limit]
    items = [
        UserReviewOut(
            id=review.id,
            movie_id=review.movie_id,
            body=review.body,
            created_at=review.created_at,
            updated_at=review.updated_at,
            username=user.username,
            author_rating=rating,
            movie=MovieBrief.model_validate(movie),
        )
        for review, rating, movie in rows
    ]
    last = rows[-1][0] if rows else None
    return UserReviewPage(
        items=items, next_cursor=pagination.encode(last.created_at, last.id) if more and last else None
    )


@router.get("/users/{username}/stats", response_model=StatsOut)
def stats(
    username: str,
    year: int | None = Query(None, ge=1870, le=2100, description="Only this year's diary; omit for all time"),
    db: Session = Depends(get_db),
):
    user = get_user_by_username(db, username)
    return user_stats(db, user.id, year, today=datetime.now(UTC).date())
