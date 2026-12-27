"""Connections: ask, accept, decline, cancel, remove; and blocking.

    PUT    /me/connections/{username}         ask (or accept, if they asked you)
    DELETE /me/connections/{username}         cancel, decline or remove
    POST   /me/connections/{username}/accept

One row per pair (models.Connection), and each change locks that row, so
simultaneous clicks on both sides end in one consistent state.
"""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import and_, delete, exists, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, aliased

from app import ratelimit, sessions
from app.database import get_db
from app.deps import get_current_user
from app.errors import ApiError
from app.models import Block, Connection, GroupInvitation, User
from app.notifications import forget, notify
from app.people import find_person_locked, lock_pair, pair, relationship
from app.routers.users import can_request
from app.schemas import PersonOut, RelationshipOut, RequestOut, RequestsOut

router = APIRouter(prefix="/me", tags=["connections"])

REQUESTS = ratelimit.Limit("connect:user", 50, 24 * 60 * 60)


def locked_row(db: Session, user: User, other: User) -> Connection | None:
    return db.get(Connection, pair(user.id, other.id), with_for_update=True, populate_existing=True)


def answer(user: User, other: User, row: Connection | None) -> RelationshipOut:
    return RelationshipOut(relationship=relationship(user.id, other.id, row))


def accept(db: Session, user: User, other: User, row: Connection) -> None:
    row.status, row.responded_at = "accepted", sessions.now()
    forget(db, user.id, actor_id=other.id)  # "wants to connect" is answered
    notify(db, [other.id], "connection_accepted", user)


@router.get("/connections/requests", response_model=RequestsOut)
def list_requests(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Waiting requests, newest first. Declined ones aren't listed."""
    rows = db.execute(
        select(Connection, User)
        .join(
            User,
            or_(
                and_(Connection.user_low_id == user.id, User.id == Connection.user_high_id),
                and_(Connection.user_high_id == user.id, User.id == Connection.user_low_id),
            ),
        )
        .where(Connection.status == "pending")
        .order_by(Connection.created_at.desc())
        .limit(200)
    ).all()
    out = RequestsOut(incoming=[], outgoing=[])
    for row, person in rows:
        box = out.outgoing if row.requested_by == user.id else out.incoming
        box.append(RequestOut(person=PersonOut.of(person), requested_at=row.created_at))
    return out


@router.put("/connections/{username}", response_model=RelationshipOut)
def ask(username: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Ask to connect. If they already asked you, this accepts."""
    other = find_person_locked(db, user, username)
    if other.id == user.id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "You can't connect with yourself.")
    row = locked_row(db, user, other)
    if row is not None and row.status == "accepted":
        return answer(user, other, row)
    if row is not None and row.status == "pending":
        if row.requested_by != user.id:
            accept(db, user, other, row)
            db.commit()
        return answer(user, other, row)

    # The same message for every reason: "they declined you" is not ours to tell.
    if not can_request(db, user.id, other, row):
        raise ApiError(status.HTTP_403_FORBIDDEN, "You can't send this person a request.", "cannot_request")
    if ratelimit.hit(db, REQUESTS, str(user.id)) > REQUESTS.max_hits:
        db.commit()
        raise ratelimit.too_many(REQUESTS)
    low, high = pair(user.id, other.id)
    stmt = insert(Connection).values(user_low_id=low, user_high_id=high, requested_by=user.id)
    # A conflict = a declined row being asked again, or both people asking at
    # this very moment. In the second case the other one's request stays.
    db.execute(
        stmt.on_conflict_do_update(
            index_elements=["user_low_id", "user_high_id"],
            set_={"requested_by": user.id, "status": "pending", "created_at": sessions.now(), "responded_at": None},
            where=Connection.status == "declined",
        )
    )
    row = locked_row(db, user, other)
    if row.status == "pending" and row.requested_by == other.id:
        accept(db, user, other, row)
    elif row.status == "pending":
        forget(db, other.id, actor_id=user.id)  # asked before and cancelled: one notification, not two
        notify(db, [other.id], "connection_request", user)
    db.commit()
    return answer(user, other, row)


@router.post("/connections/{username}/accept", response_model=RelationshipOut)
def accept_request(username: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    other = find_person_locked(db, user, username)
    row = locked_row(db, user, other)
    if row is not None and row.status == "pending" and row.requested_by == other.id:
        accept(db, user, other, row)
        db.commit()
    elif row is None or row.status != "accepted":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "There is no request to accept.")
    return answer(user, other, row)


def end_invitations_between(db: Session, a: User, b: User) -> None:
    db.execute(
        delete(GroupInvitation).where(
            or_(
                and_(GroupInvitation.inviter_id == a.id, GroupInvitation.invitee_id == b.id),
                and_(GroupInvitation.inviter_id == b.id, GroupInvitation.invitee_id == a.id),
            )
        )
    )


@router.delete("/connections/{username}", response_model=RelationshipOut)
def end_connection(username: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Cancel your request, decline theirs, or remove a connection: whichever
    applies. Nothing to end is fine too."""
    other = find_person_locked(db, user, username)
    row = locked_row(db, user, other)
    if row is None or row.status == "declined":
        return answer(user, other, None)
    if row.status == "pending" and row.requested_by == other.id:
        # Kept, so they can't simply ask again right away (see can_request).
        row.status, row.responded_at = "declined", sessions.now()
        forget(db, user.id, actor_id=other.id)
    else:
        db.delete(row)
        # Only connections can be invited to a group, so an invitation that is
        # still open ends too: it would let them into a private group.
        end_invitations_between(db, user, other)
        forget(db, other.id, actor_id=user.id)
    db.commit()
    return answer(user, other, None)


# ---------- blocking ----------


@router.get("/blocks", response_model=list[PersonOut])
def list_blocks(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    theirs = aliased(Block)
    rows = db.execute(
        select(User, exists().where(theirs.blocker_id == User.id, theirs.blocked_id == user.id))
        .join(Block, Block.blocked_id == User.id)
        .where(Block.blocker_id == user.id)
        .order_by(Block.created_at.desc())
    )
    # Someone who blocked you too: only the name you typed yourself, not the
    # name and picture they are hiding from you.
    return [
        PersonOut(username=p.username, display_name=None, avatar_url=None) if hidden else PersonOut.of(p)
        for p, hidden in rows
    ]


@router.put("/blocks/{username}", status_code=status.HTTP_204_NO_CONTENT)
def block(username: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Neither of you sees the other any more; a connection, request or group
    invitation between you ends."""
    theirs = select(User.id).where(func.lower(User.username) == username.lower()).scalar_subquery()
    if db.scalar(select(Block).where(Block.blocker_id == user.id, Block.blocked_id == theirs)):
        return  # already done
    # Looked up without the block filter: someone who blocked you first can be
    # blocked too. Otherwise they alone would decide when contact reopens.
    other = db.scalar(select(User).where(User.id == theirs))
    if other is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such user")
    if other.id == user.id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "You can't block yourself.")
    lock_pair(db, user.id, other.id)
    db.execute(insert(Block).values(blocker_id=user.id, blocked_id=other.id).on_conflict_do_nothing())
    low, high = pair(user.id, other.id)
    # A declined request stays: it is what stops them asking again right away,
    # and block + unblock must not reset that.
    db.execute(
        delete(Connection).where(
            Connection.user_low_id == low, Connection.user_high_id == high, Connection.status != "declined"
        )
    )
    end_invitations_between(db, user, other)
    forget(db, user.id, actor_id=other.id)
    forget(db, other.id, actor_id=user.id)
    db.commit()


@router.delete("/blocks/{username}", status_code=status.HTTP_204_NO_CONTENT)
def unblock(username: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    other = select(User.id).where(func.lower(User.username) == username.lower()).scalar_subquery()
    db.execute(delete(Block).where(Block.blocker_id == user.id, Block.blocked_id == other))
    db.commit()
