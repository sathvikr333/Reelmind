"""Taking a deletion back, exactly.

DELETE on a review, a diary entry or a watchlist film copies the row into
`deleted_items` in the same transaction, and answers with that copy's id in
the X-Undo-Id header. POST /me/undo/{id} puts the row back as it was: same
id, same dates, so it returns to its old place in every list.

Why not send it again from the browser? A new review would get a new date and
jump to the top. And why not let the browser wait before deleting? Closing
the tab would silently keep what you asked to delete.

A copy can be used once, only by its owner, for UNDO_FOR; the website shows
its button for less. Then the daily cleaning deletes it for good.
"""

import uuid
from datetime import date, datetime, timedelta

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy import Date, DateTime, delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user
from app.errors import ApiError
from app.models import DeletedItem, DiaryEntry, Movie, Review, User, WatchlistItem

UNDO_FOR = timedelta(minutes=5)
KINDS = {"review": Review, "diary": DiaryEntry, "watchlist": WatchlistItem}

router = APIRouter(prefix="/me", tags=["me"])


def _to_json(value):
    return value.isoformat() if isinstance(value, date | datetime) else value


def remember(db: Session, response: Response, row: Review | DiaryEntry | WatchlistItem) -> None:
    """Call it before the delete; the caller commits both together."""
    kind = next(name for name, model in KINDS.items() if isinstance(row, model))
    data = {column.key: _to_json(getattr(row, column.key)) for column in row.__table__.columns}
    copy = DeletedItem(id=uuid.uuid4(), user_id=row.user_id, kind=kind, data=data)
    db.add(copy)
    response.headers["X-Undo-Id"] = str(copy.id)


def _from_json(model, data: dict) -> dict:
    values = {}
    for column in model.__table__.columns:
        # A column added since the copy was made: leave it to its default.
        if column.key in data:
            value = data[column.key]
            if value is not None and isinstance(column.type, DateTime):
                value = datetime.fromisoformat(value)
            elif value is not None and isinstance(column.type, Date):
                value = date.fromisoformat(value)
            values[column.key] = value
    return values


@router.post("/undo/{undo_id}", status_code=status.HTTP_204_NO_CONTENT)
def undo(undo_id: uuid.UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    # DELETE ... RETURNING: of two clicks at once, only one gets the row.
    row = db.execute(
        delete(DeletedItem)
        .where(
            DeletedItem.id == undo_id,
            DeletedItem.user_id == user.id,
            DeletedItem.deleted_at > func.now() - UNDO_FOR,
        )
        .returning(DeletedItem.kind, DeletedItem.data)
    ).one_or_none()
    if row is None:
        raise ApiError(status.HTTP_404_NOT_FOUND, "It's too late to undo this.", "undo_gone")
    model, values = KINDS[row.kind], _from_json(KINDS[row.kind], row.data)
    if db.scalar(select(Movie.id).where(Movie.id == values["movie_id"])) is None:
        raise ApiError(status.HTTP_404_NOT_FOUND, "That film isn't on ReelMind any more.", "undo_gone")
    # Meanwhile you may have reviewed or saved the film again (another tab).
    # The newer one wins: never overwrite it.
    put_back = db.scalar(insert(model).values(**values).on_conflict_do_nothing().returning(model.id))
    db.commit()
    if put_back is None and row.kind != "watchlist":  # already saved again: that is what was asked for
        raise ApiError(status.HTTP_409_CONFLICT, "There is a newer one already, so nothing was changed.", "undo_newer")
