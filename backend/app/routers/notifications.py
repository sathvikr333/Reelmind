"""Your in-app notifications. Written by app/notifications.py."""

import random

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy import delete, exists, func, or_, select, update
from sqlalchemy.orm import Session

from app import pagination
from app.database import get_db
from app.deps import get_current_user
from app.models import Group, GroupInvitation, GroupMember, Movie, Notification, User
from app.privacy import not_blocked
from app.schemas import MovieBrief, NotificationGroup, NotificationOut, NotificationPage, PersonOut

router = APIRouter(prefix="/me/notifications", tags=["notifications"])

KEEP_DAYS = 90


def shown_to(user: User):
    """Rows this person may still see: nobody they're in a block with, and no
    private group they have since left (its name may have changed)."""
    in_group = exists().where(GroupMember.group_id == Notification.group_id, GroupMember.user_id == user.id)
    invited = exists().where(GroupInvitation.group_id == Notification.group_id, GroupInvitation.invitee_id == user.id)
    return (
        Notification.user_id == user.id,
        not_blocked(user.id, Notification.actor_id),
        or_(Notification.group_id.is_(None), in_group, invited),
    )


@router.get("", response_model=NotificationPage)
def list_notifications(
    limit: int = Query(20, ge=1, le=50),
    cursor: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    stmt = (
        select(Notification, User, Group, Movie)
        .join(User, User.id == Notification.actor_id)
        .outerjoin(Group, Group.id == Notification.group_id)
        .outerjoin(Movie, Movie.id == Notification.movie_id)
        .where(*shown_to(user))
    )
    if cursor:
        (before,) = pagination.decode(cursor, int)
        stmt = stmt.where(Notification.id < before)
    rows = db.execute(stmt.order_by(Notification.id.desc()).limit(limit + 1)).all()
    more = len(rows) > limit
    rows = rows[:limit]
    unread = db.scalar(
        select(func.count()).select_from(Notification).where(Notification.read_at.is_(None), *shown_to(user))
    )
    page = NotificationPage(
        items=[
            NotificationOut(
                id=n.id,
                kind=n.kind,
                actor=PersonOut.of(actor),
                group=NotificationGroup(id=group.id, name=group.name) if group else None,
                movie=MovieBrief.model_validate(movie) if movie else None,
                created_at=n.created_at,
                read=n.read_at is not None,
            )
            for n, actor, group, movie in rows
        ],
        next_cursor=pagination.encode(rows[-1][0].id) if more else None,
        unread=unread,
    )
    if random.random() < 0.02:  # noqa: S311 (housekeeping now and then, not security)
        old = func.now() - func.make_interval(0, 0, 0, KEEP_DAYS)
        db.execute(delete(Notification).where(Notification.user_id == user.id, Notification.created_at < old))
        db.commit()
    return page


@router.post("/read", status_code=status.HTTP_204_NO_CONTENT)
def mark_read(
    up_to: int = Query(ge=1, description="The newest id you have seen"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Mark everything up to this one as read. Later arrivals stay unread."""
    db.execute(
        update(Notification)
        .where(Notification.user_id == user.id, Notification.id <= up_to, Notification.read_at.is_(None))
        .values(read_at=func.now())
    )
    db.commit()
