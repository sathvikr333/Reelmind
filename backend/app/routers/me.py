"""The signed-in user's own data. Every route here needs a valid access token.

Authorization is built into the queries: every one filters on the caller's
user_id, so there is no URL that can reach another user's watchlist.
"""

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app import ratelimit, undo
from app.database import get_db
from app.deps import get_current_user
from app.models import Movie, User, WatchlistItem
from app.routers.reviews import CLICKS
from app.schemas import MovieOut

router = APIRouter(prefix="/me", tags=["me"])

# The website loads the whole watchlist at once, to mark saved films everywhere.
MAX_WATCHLIST = 2000


@router.get("/watchlist", response_model=list[MovieOut])
def list_watchlist(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """The caller's saved films, most recently added first."""
    stmt = (
        select(Movie)
        .join(WatchlistItem, WatchlistItem.movie_id == Movie.id)
        .where(WatchlistItem.user_id == user.id)
        .order_by(WatchlistItem.added_at.desc(), WatchlistItem.id.desc())
    )
    return db.scalars(stmt).all()


# PUT and DELETE on the item's own URL are idempotent: doing them twice has
# the same result as once. A double click or a network retry can't create a
# duplicate or an error.
@router.put("/watchlist/{movie_id}", status_code=status.HTTP_204_NO_CONTENT)
def add_to_watchlist(movie_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ratelimit.enforce(db, CLICKS, user.id)
    if db.get(Movie, movie_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Movie not found")
    others = select(func.count()).where(WatchlistItem.user_id == user.id, WatchlistItem.movie_id != movie_id)
    if db.scalar(others) >= MAX_WATCHLIST:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"Your watchlist is full ({MAX_WATCHLIST} films). Remove some first."
        )
    # ON CONFLICT DO NOTHING: already saved = nothing to do (UNIQUE user+movie).
    db.execute(insert(WatchlistItem).values(user_id=user.id, movie_id=movie_id).on_conflict_do_nothing())
    db.commit()


@router.delete("/watchlist/{movie_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_from_watchlist(
    movie_id: int, response: Response, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    saved = db.scalar(
        delete(WatchlistItem)
        .where(WatchlistItem.user_id == user.id, WatchlistItem.movie_id == movie_id)
        .returning(WatchlistItem)
    )
    if saved is not None:
        undo.remember(db, response, saved)
    db.commit()
