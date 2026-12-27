"""Writing in-app notifications, in the same transaction as what caused them."""

from sqlalchemy import Boolean, cast, delete, func, insert, literal, select
from sqlalchemy.orm import Session

from app.models import Notification, User
from app.privacy import blocked


def notify(
    db: Session,
    recipients,
    kind: str,
    actor: User,
    *,
    group_id: int | None = None,
    movie_id: int | None = None,
) -> None:
    """Tell people something happened. The caller commits.

    `recipients` is a list of user ids or a SELECT of them. One INSERT ...
    SELECT, however many people: it skips the actor, anyone who switched this
    kind off, and anyone in a block with the actor."""
    wants_it = func.coalesce(cast(User.preferences[f"notify_{kind}"].astext, Boolean), True)
    db.execute(
        insert(Notification).from_select(
            ["user_id", "kind", "actor_id", "group_id", "movie_id"],
            select(User.id, literal(kind), literal(actor.id), literal(group_id), literal(movie_id)).where(
                User.id.in_(recipients), User.id != actor.id, wants_it, ~blocked(actor.id, User.id)
            ),
        )
    )


def forget(db: Session, user_id: int, *, actor_id: int | None = None, group_id: int | None = None) -> None:
    """Remove notifications that no longer make sense (request withdrawn, left
    the group). The caller commits."""
    stmt = delete(Notification).where(Notification.user_id == user_id)
    if group_id is not None:
        stmt = stmt.where(Notification.group_id == group_id)
    if actor_id is not None:
        stmt = stmt.where(Notification.actor_id == actor_id, Notification.kind.like("connection%"))
    db.execute(stmt)
