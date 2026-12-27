"""Finding a person by username, respecting blocks and privacy settings."""

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import Connection, User
from app.privacy import Section, can_see, not_blocked
from app.schemas import Relationship

SECTION_NAMES = {
    "watchlist": "watchlist",
    "watched": "watched films",
    "ratings": "ratings",
    "reviews": "reviews",
    "connections": "connections",
    "profile": "profile",
}


def find_person(db: Session, viewer: User | None, username: str) -> User:
    """404 if there is nobody by that name, or a block stands between you:
    the answer is the same, so a block isn't revealed."""
    # lower() on both sides matches the unique index users_username_lower_key,
    # so this is an index lookup and "Alice" finds "alice".
    user = db.scalar(
        select(User).where(
            func.lower(User.username) == username.lower(), not_blocked(viewer.id if viewer else None, User.id)
        )
    )
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such user")
    return user


def lock_pair(db: Session, a: int, b: int) -> None:
    """Until commit, nobody else can change what is between these two people.
    A row lock can't do this: there may be no row yet, and a request sent at
    the very moment of a block must not slip past it."""
    db.execute(select(func.pg_advisory_xact_lock(*pair(a, b))))


def find_person_locked(db: Session, viewer: User, username: str) -> User:
    """find_person, for changes between the two of you."""
    lock_pair(db, viewer.id, find_person(db, viewer, username).id)
    return find_person(db, viewer, username)  # again: a block may have come first


def open_section(db: Session, viewer: User | None, username: str, section: Section) -> User:
    """The person, if this section of theirs is open to the viewer; else 403."""
    user = find_person(db, viewer, username)
    if not can_see(db, viewer, user, section)[section]:
        raise ApiError(
            status.HTTP_403_FORBIDDEN, f"@{user.username} keeps their {SECTION_NAMES[section]} private.", "private"
        )
    return user


def pair(a: int, b: int) -> tuple[int, int]:
    """The key of the one connections row two people share."""
    return (a, b) if a < b else (b, a)


def relationship(viewer_id: int, other_id: int, row: Connection | None) -> Relationship:
    if viewer_id == other_id:
        return "self"
    if row is None or row.status == "declined":
        return "none"  # the person who asked isn't told they were declined
    if row.status == "accepted":
        return "connected"
    return "requested" if row.requested_by == viewer_id else "wants_to_connect"
