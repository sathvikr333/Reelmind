"""Ratings (1-10) and thumbs up/down on films, plus "my state" for a film page.

One rating and one reaction per user per film. PUT sets it (first time or a
change), DELETE removes it; both are idempotent, so a retry or double-click
is harmless. INSERT ... ON CONFLICT DO UPDATE does "create or change" in ONE
atomic statement: no "SELECT, then INSERT or UPDATE" race between two
requests.

The film's average and counts are NOT computed here: triggers in the
database adjust movies.rating_count / rating_sum / like_count / dislike_count
in the same transaction (migration 440154593579). This code only writes the
user's row and reads the film's updated numbers back.
"""

from fastapi import APIRouter, Depends
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app import ratelimit
from app.database import get_db
from app.deps import get_current_user
from app.models import DiaryEntry, MovieReaction, Rating, Review, User
from app.routers.reviews import CLICKS, require_movie, review_query, to_out
from app.schemas import MovieStats, MyMovieState, RatingHistogram, RatingIn, ReactionIn

router = APIRouter(tags=["ratings"])

REACTION_VALUES = {"like": 1, "dislike": -1}


def _stats(db: Session, movie_id: int) -> MovieStats:
    movie = require_movie(db, movie_id)
    db.refresh(movie)  # the trigger changed the row: read it again
    return MovieStats.model_validate(movie)


@router.put("/movies/{movie_id}/rating", response_model=MovieStats)
def rate(movie_id: int, body: RatingIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ratelimit.enforce(db, CLICKS, user.id)
    require_movie(db, movie_id)
    stmt = insert(Rating).values(user_id=user.id, movie_id=movie_id, rating=body.rating)
    db.execute(
        stmt.on_conflict_do_update(
            constraint="ratings_user_movie_unique",
            # `excluded` = the row we tried to insert.
            set_={"rating": stmt.excluded.rating, "updated_at": func.now()},
            # Same rating again: skip the write (and the trigger) entirely.
            where=Rating.rating != stmt.excluded.rating,
        )
    )
    db.commit()
    return _stats(db, movie_id)


@router.delete("/movies/{movie_id}/rating", response_model=MovieStats)
def unrate(movie_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ratelimit.enforce(db, CLICKS, user.id)
    require_movie(db, movie_id)
    db.execute(delete(Rating).where(Rating.user_id == user.id, Rating.movie_id == movie_id))
    db.commit()
    return _stats(db, movie_id)


@router.put("/movies/{movie_id}/reaction", response_model=MovieStats)
def react(movie_id: int, body: ReactionIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ratelimit.enforce(db, CLICKS, user.id)
    require_movie(db, movie_id)
    value = REACTION_VALUES[body.value]
    stmt = insert(MovieReaction).values(user_id=user.id, movie_id=movie_id, value=value)
    db.execute(
        stmt.on_conflict_do_update(
            index_elements=["user_id", "movie_id"],
            set_={"value": stmt.excluded.value},
            where=MovieReaction.value != stmt.excluded.value,
        )
    )
    db.commit()
    return _stats(db, movie_id)


@router.delete("/movies/{movie_id}/reaction", response_model=MovieStats)
def unreact(movie_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ratelimit.enforce(db, CLICKS, user.id)
    require_movie(db, movie_id)
    db.execute(delete(MovieReaction).where(MovieReaction.user_id == user.id, MovieReaction.movie_id == movie_id))
    db.commit()
    return _stats(db, movie_id)


@router.get("/movies/{movie_id}/ratings", response_model=RatingHistogram)
def rating_histogram(movie_id: int, db: Session = Depends(get_db)):
    """How many people gave each score: read from the (movie_id, rating)
    index alone, never the table."""
    require_movie(db, movie_id)
    rows = db.execute(
        select(Rating.rating, func.count()).where(Rating.movie_id == movie_id).group_by(Rating.rating)
    ).all()
    counts = [0] * 10
    for rating, n in rows:
        counts[rating - 1] = n
    return RatingHistogram(counts=counts)


@router.get("/movies/{movie_id}/me", response_model=MyMovieState)
def my_state(movie_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """The caller's rating, reaction, review and watch history of one film:
    the film page needs all of it, so one request instead of four."""
    require_movie(db, movie_id)
    rating = db.scalar(select(Rating.rating).where(Rating.user_id == user.id, Rating.movie_id == movie_id))
    value = db.scalar(
        select(MovieReaction.value).where(MovieReaction.user_id == user.id, MovieReaction.movie_id == movie_id)
    )
    row = db.execute(review_query(user).where(Review.user_id == user.id, Review.movie_id == movie_id)).first()
    times, last = db.execute(
        select(func.count(), func.max(DiaryEntry.watched_on)).where(
            DiaryEntry.user_id == user.id, DiaryEntry.movie_id == movie_id
        )
    ).one()
    return MyMovieState(
        rating=rating,
        reaction={1: "like", -1: "dislike"}.get(value) if value is not None else None,
        review=to_out(row) if row else None,
        times_watched=times,
        last_watched_on=last,
    )
