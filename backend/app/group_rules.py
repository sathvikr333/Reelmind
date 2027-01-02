"""Who may do what in a group. Every group route starts with `membership()`.

    member  sees everything, recommends, votes, uses the shared watchlist
    admin   + edits the group, invites, removes members, removes any film
    owner   + appoints admins, transfers ownership, deletes the group

A private group answers 404 to outsiders, exactly like a group that doesn't
exist: a 403 would confirm that it does.
"""

from fastapi import HTTPException, status
from sqlalchemy import case, func, select, update
from sqlalchemy.orm import Session

from app.models import Group, GroupEvent, GroupInvitation, GroupMember, GroupMovie, User

RANK = {"member": 1, "admin": 2, "owner": 3}
MAX_MEMBERS = 200
MAX_GROUPS = 200  # per person: "my groups" is one list, without pages


def not_found() -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, "Group not found")


def membership(
    db: Session, group_id: int, user: User, at_least: str = "member", *, lock: bool = False
) -> tuple[Group, GroupMember]:
    """The group and the caller's membership, or 404/403.

    lock=True locks the group row until commit. Everything that changes roles
    or membership takes it, so checks like "is there still an owner?" can't be
    made stale by another request in between."""
    stmt = select(Group).where(Group.id == group_id)
    group = db.scalar(stmt.with_for_update() if lock else stmt)
    if group is None:
        raise not_found()
    member = db.scalar(
        select(GroupMember)
        .where(GroupMember.group_id == group_id, GroupMember.user_id == user.id)
        .execution_options(populate_existing=True)
    )
    if member is None:
        if group.visibility == "private":
            raise not_found()
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Join this group first.")
    if RANK[member.role] < RANK[at_least]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, f"Only a group {at_least} can do that.")
    return group, member


def add_member(db: Session, group: Group, user: User, role: str = "member") -> None:
    """The caller holds the group lock and commits."""
    count = db.scalar(select(func.count()).select_from(GroupMember).where(GroupMember.group_id == group.id))
    if count >= MAX_MEMBERS:
        raise HTTPException(status.HTTP_409_CONFLICT, "This group is full.")
    joined = db.scalar(select(func.count()).select_from(GroupMember).where(GroupMember.user_id == user.id))
    if joined >= MAX_GROUPS:
        raise HTTPException(status.HTTP_409_CONFLICT, f"You can be in {MAX_GROUPS} groups at most. Leave one first.")
    db.add(GroupMember(group_id=group.id, user_id=user.id, role=role))
    db.add(GroupEvent(group_id=group.id, actor_id=user.id, kind="joined" if role != "owner" else "created"))


def lock_groups_of(db: Session, user_id: int) -> None:
    """Lock every group this person is in, for account deletion.

    The order is always groups first (by id), then the user row, as in every
    other group change (which inserts notifications that refer to users).
    All their groups, not only the ones they own: ownership could be
    transferred to them at this very moment."""
    theirs = select(GroupMember.group_id).where(GroupMember.user_id == user_id)
    db.scalars(select(Group.id).where(Group.id.in_(theirs)).order_by(Group.id).with_for_update()).all()


def hand_over_or_delete(db: Session, user_id: int) -> None:
    """Before an account is deleted: every group it owns goes to the longest
    serving admin, or else the longest serving member. With nobody left, the
    group is deleted. What they wrote about films goes too; the films stay.
    The caller holds lock_groups_of() and commits."""
    db.execute(update(GroupMovie).where(GroupMovie.added_by == user_id, GroupMovie.note.is_not(None)).values(note=None))
    owned = select(GroupMember.group_id).where(GroupMember.user_id == user_id, GroupMember.role == "owner")
    groups = db.scalars(select(Group).where(Group.id.in_(owned)).order_by(Group.id)).all()
    for group in groups:
        heir = db.scalar(
            select(GroupMember)
            .where(GroupMember.group_id == group.id, GroupMember.user_id != user_id)
            .order_by(case((GroupMember.role == "admin", 0), else_=1), GroupMember.joined_at, GroupMember.user_id)
            .limit(1)
            .with_for_update()
        )
        if heir is None:
            db.delete(group)
            continue
        old = db.get(GroupMember, (group.id, user_id))
        old.role = "member"  # first: the database allows only one owner
        db.flush()
        heir.role = "owner"
    db.flush()


def has_invitation(db: Session, group_id: int, user_id: int) -> bool:
    return db.get(GroupInvitation, (group_id, user_id)) is not None
