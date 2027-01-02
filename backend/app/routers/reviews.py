"""Reviews: everyone can read them; only the author can edit or delete one.

Authentication says WHO you are (get_current_user, 401 if unknown).
Authorization says WHAT you may do: editing someone else's review is a 403.

Listing uses KEYSET (cursor) pagination instead of OFFSET. OFFSET 100000
makes Postgres walk past 100,000 rows to throw them away, so deep pages get
slower and slower; and if a review is posted while you read, OFFSET pages
shift and you see one twice. A cursor says "continue after (created_at, id)
of the last review you got": with the index reviews_movie_created_idx that is
one index seek, as fast on page 5,000 as on page 1, and stable while new
reviews arrive.
"""

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import Select, and_, case, func, select, tuple_
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app import flags, pagination, ratelimit, undo
from app.database import get_db
from app.deps import get_current_user, get_optional_user
from app.models import Movie, Rating, Review, User
from app.privacy import visible
from app.schemas import ReviewIn, ReviewOut, ReviewPage, avatar_url

router = APIRouter(tags=["reviews"])

MAX_PAGE = 50
# Far more than anyone types by hand; stops a script filling the database.
WRITES = ratelimit.Limit("write:user", 300, 60 * 60)
# The same for one-click actions: ratings, thumbs, the watchlist, votes.
CLICKS = ratelimit.Limit("click:user", 1000, 60 * 60)


def review_query(viewer: User | None) -> Select:
    """The reviews this viewer may read, with their author and the author's
    current rating of the film (if THAT is open to the viewer).
    One query for a whole page: no extra query per review (no N+1)."""
    viewer_id = viewer.id if viewer else None
    rating = case((visible(viewer_id, "ratings"), Rating.rating), else_=None)
    return (
        select(Review, User.username, User.avatar_key, rating)
        .join(User, User.id == Review.user_id)
        .where(visible(viewer_id, "reviews"))
        # LEFT (outer) join: a review whose author hasn't rated still appears.
        .outerjoin(Rating, and_(Rating.user_id == Review.user_id, Rating.movie_id == Review.movie_id))
    )


def to_out(row) -> ReviewOut:
    review, username, avatar_key, rating = row[:4]
    return ReviewOut(
        id=review.id,
        movie_id=review.movie_id,
        body=review.body,
        created_at=review.created_at,
        updated_at=review.updated_at,
        username=username,
        author_rating=rating,
        author_avatar_url=avatar_url(avatar_key),
        has_spoilers=review.has_spoilers,
    )


def require_movie(db: Session, movie_id: int) -> Movie:
    movie = db.get(Movie, movie_id)
    if movie is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Movie not found")
    return movie


@router.get("/movies/{movie_id}/reviews", response_model=ReviewPage)
def list_reviews(
    movie_id: int,
    limit: int = Query(20, ge=1, le=MAX_PAGE),
    cursor: str | None = None,
    viewer: User | None = Depends(get_optional_user),
    db: Session = Depends(get_db),
):
    """A film's reviews, newest first. Pass next_cursor to get the next page."""
    require_movie(db, movie_id)
    stmt = review_query(viewer).where(Review.movie_id == movie_id)
    # Counted with the same privacy rule: the film's own counter includes
    # reviews this viewer can't open.
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    if cursor:
        created, review_id = pagination.decode(cursor, datetime, int)
        # Row comparison: "(created_at, id) comes before the cursor's" in the
        # newest-first order. id breaks ties between equal timestamps.
        stmt = stmt.where(tuple_(Review.created_at, Review.id) < tuple_(created, review_id))
    # Ask for one extra row: if it exists, there is a next page.
    rows = db.execute(stmt.order_by(Review.created_at.desc(), Review.id.desc()).limit(limit + 1)).all()
    more = len(rows) > limit
    rows = rows[:limit]
    return ReviewPage(
        items=[to_out(row) for row in rows],
        next_cursor=pagination.encode(rows[-1][0].created_at, rows[-1][0].id) if more else None,
        total=total,
    )


@router.post(
    "/movies/{movie_id}/reviews",
    response_model=ReviewOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(flags.require("reviews"))],
)
def create_review(movie_id: int, body: ReviewIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Post your review of a film (one per film: edit it with PATCH)."""
    ratelimit.enforce(db, WRITES, user.id)
    require_movie(db, movie_id)
    # ON CONFLICT DO NOTHING + RETURNING: no row back = you already reviewed
    # it. Safe even when a double-click sends two requests at once (the
    # UNIQUE constraint decides, not a check-then-insert race).
    new_id = db.scalar(
        insert(Review)
        .values(user_id=user.id, movie_id=movie_id, body=body.body, has_spoilers=bool(body.has_spoilers))
        .on_conflict_do_nothing(index_elements=["user_id", "movie_id"])
        .returning(Review.id)
    )
    if new_id is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "You already reviewed this film. Edit your review instead.")
    db.commit()
    return to_out(db.execute(review_query(user).where(Review.id == new_id)).one())


def own_review(db: Session, review_id: int, user: User) -> Review:
    review = db.get(Review, review_id)
    if review is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Review not found")
    if review.user_id != user.id:
        # 403: we know who you are, and it isn't yours.
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only change your own reviews.")
    return review


@router.patch("/reviews/{review_id}", response_model=ReviewOut, dependencies=[Depends(flags.require("reviews"))])
def edit_review(review_id: int, body: ReviewIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    review = own_review(db, review_id, user)
    if body.has_spoilers is not None:
        review.has_spoilers = body.has_spoilers
    review.body = body.body  # updated_at is set by onupdate=now()
    db.commit()
    return to_out(db.execute(review_query(user).where(Review.id == review_id)).one())


@router.delete("/reviews/{review_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_review(
    review_id: int, response: Response, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    review = own_review(db, review_id, user)
    undo.remember(db, response, review)
    db.delete(review)
    db.commit()
