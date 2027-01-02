"""Deleting what nobody needs any more. The job worker runs it once a day.

Most of these are also tidied where they are used, but only for people who
come back. This covers everybody else, so no table grows forever.
"""

import logging

from sqlalchemy import ColumnElement, delete, func, select
from sqlalchemy.orm import Session

from app.models import (
    DeletedItem,
    EmailToken,
    GroupEvent,
    IdempotencyKey,
    Job,
    Notification,
    RateLimitHit,
    RefreshToken,
)
from app.undo import UNDO_FOR

log = logging.getLogger("reelmind.housekeeping")

BATCH = 5000  # short transactions: a big DELETE would hold its locks for long
MAX_BATCHES = 200


def _older(column, days: int) -> ColumnElement[bool]:
    return column < func.now() - func.make_interval(0, 0, 0, days)


RULES = [
    (Notification, _older(Notification.created_at, 90)),
    (GroupEvent, _older(GroupEvent.created_at, 365)),
    # An expired token is refused with or without its row.
    (RefreshToken, _older(RefreshToken.expires_at, 1)),
    (EmailToken, _older(EmailToken.expires_at, 1)),
    # A retry comes within seconds or minutes, never a day later.
    (IdempotencyKey, _older(IdempotencyKey.created_at, 1)),
    # Undo works for minutes. After a day at most, deleted means deleted.
    (DeletedItem, DeletedItem.deleted_at < func.now() - UNDO_FOR),
    (Job, _older(Job.failed_at, 30)),
    (RateLimitHit, _older(RateLimitHit.window_start, 2)),
]


def clean(db: Session) -> dict[str, int]:
    """Returns how many rows went, per table."""
    gone = {}
    for model, too_old in RULES:
        key = model.__table__.primary_key.columns
        total = 0
        for _ in range(MAX_BATCHES):
            # SKIP LOCKED: never wait for, or hold up, a row someone is using.
            some = select(*key).where(too_old).limit(BATCH).with_for_update(skip_locked=True).cte("some")
            match = [column == some.c[column.name] for column in key]
            count = db.execute(delete(model).where(*match).execution_options(synchronize_session=False)).rowcount
            db.commit()
            total += count
            if count < BATCH:
                break
        if total:
            gone[model.__tablename__] = total
    log.info("housekeeping done", extra={"fields": {"deleted": gone}})
    return gone
