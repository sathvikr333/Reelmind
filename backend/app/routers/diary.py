"""The diary: "I watched this film on this day". Rewatches are separate entries.

Writing is only for yourself (/me/diary...). Reading a diary is public
(/users/{username}/diary), like a Letterboxd profile.

Entries that aren't yours answer 404, not 403: under /me there's nothing of
anyone else's to find, and a 403 would confirm the id exists.
"""

from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import Select, and_, exists, select, tuple_
from sqlalchemy.orm import Session, aliased

from app import pagination
from app.database import get_db
from app.deps import get_current_user
from app.models import DiaryEntry, Movie, Rating, User
from app.routers.reviews import require_movie
from app.routers.users import get_user_by_username
from app.schemas import DiaryEdit, DiaryEntryOut, DiaryIn, DiaryPage, MovieBrief

router = APIRouter(tags=["diary"])

MAX_PAGE = 100


def check_date(watched_on: date) -> None:
    # "Today" depends on where you are: allow one day ahead of UTC so someone
    # in Sydney can log a film the evening it's already tomorrow in UTC.
    latest = datetime.now(timezone.utc).date() + timedelta(days=1)
    if watched_on > latest:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "You can't log a watch in the future.")
    if watched_on < date(1870, 1, 1):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "That date is too early.")


def diary_query() -> Select:
    """Entries with their film, the owner's current rating, and whether it is
    a rewatch: all in ONE query for a whole page."""
    earlier = aliased(DiaryEntry)
    rewatch = exists().where(
        earlier.user_id == DiaryEntry.user_id,
        earlier.movie_id == DiaryEntry.movie_id,
        # Earlier = an older date, or the same day but logged before it.
        tuple_(earlier.watched_on, earlier.id) < tuple_(DiaryEntry.watched_on, DiaryEntry.id),
    )
    return (
        select(DiaryEntry, Movie, Rating.rating, rewatch.label("rewatch"))
        .join(Movie, Movie.id == DiaryEntry.movie_id)
        .outerjoin(Rating, and_(Rating.user_id == DiaryEntry.user_id, Rating.movie_id == DiaryEntry.movie_id))
    )


def to_out(row) -> DiaryEntryOut:
    entry, movie, rating, rewatch = row
    return DiaryEntryOut(
        id=entry.id,
        watched_on=entry.watched_on,
        rewatch=rewatch,
        rating=rating,
        movie=MovieBrief.model_validate(movie),
    )


def one_entry(db: Session, entry_id: int) -> DiaryEntryOut:
    return to_out(db.execute(diary_query().where(DiaryEntry.id == entry_id)).one())


@router.post("/me/diary", response_model=DiaryEntryOut, status_code=status.HTTP_201_CREATED)
def log_watch(body: DiaryIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Log a watch. Logging the same film again is a rewatch, not an error."""
    check_date(body.watched_on)
    require_movie(db, body.movie_id)
    entry = DiaryEntry(user_id=user.id, movie_id=body.movie_id, watched_on=body.watched_on)
    db.add(entry)
    db.commit()
    return one_entry(db, entry.id)


def own_entry(db: Session, entry_id: int, user: User) -> DiaryEntry:
    entry = db.scalar(select(DiaryEntry).where(DiaryEntry.id == entry_id, DiaryEntry.user_id == user.id))
    if entry is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Diary entry not found")
    return entry


@router.patch("/me/diary/{entry_id}", response_model=DiaryEntryOut)
def change_date(entry_id: int, body: DiaryEdit, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    check_date(body.watched_on)
    entry = own_entry(db, entry_id, user)
    entry.watched_on = body.watched_on
    db.commit()
    return one_entry(db, entry_id)


@router.delete("/me/diary/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_entry(entry_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    db.delete(own_entry(db, entry_id, user))
    db.commit()


@router.get("/users/{username}/diary", response_model=DiaryPage)
def user_diary(
    username: str,
    limit: int = Query(30, ge=1, le=MAX_PAGE),
    cursor: str | None = None,
    db: Session = Depends(get_db),
):
    """Someone's diary, newest watch first, in cursor pages."""
    user = get_user_by_username(db, username)
    stmt = diary_query().where(DiaryEntry.user_id == user.id)
    if cursor:
        watched_on, entry_id = pagination.decode(cursor, date, int)
        stmt = stmt.where(tuple_(DiaryEntry.watched_on, DiaryEntry.id) < tuple_(watched_on, entry_id))
    rows = db.execute(stmt.order_by(DiaryEntry.watched_on.desc(), DiaryEntry.id.desc()).limit(limit + 1)).all()
    more = len(rows) > limit
    rows = rows[:limit]
    last = rows[-1][0] if rows else None
    return DiaryPage(
        items=[to_out(row) for row in rows],
        next_cursor=pagination.encode(last.watched_on, last.id) if more and last else None,
    )
