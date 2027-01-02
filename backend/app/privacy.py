"""Who may see what. EVERY route that returns someone's data goes through here.

Two forms of the same rule:
- can_see(...) answers for one person (a profile page);
- visible(...) is the rule as SQL, for lists that mix many people (a film's
  reviews). Filtering in SQL, not in Python afterwards, keeps pages full and
  makes it impossible to forget a row.

The rule: you always see your own data. Otherwise nobody in a block sees the
other, and both the profile AND the specific section must be open to you. A
private profile therefore closes everything, whatever the sections say.

Not covered on purpose: a film's average, histogram and counts. They are
anonymous totals and include everyone's ratings.
"""

from typing import Literal

from sqlalchemy import ColumnElement, and_, false, literal, or_, select, true, union_all
from sqlalchemy.orm import Session, aliased

from app import rls
from app.models import Block, Connection, User

Section = Literal["profile", "watchlist", "watched", "ratings", "reviews", "connections"]
SECTIONS: tuple[Section, ...] = ("watchlist", "watched", "ratings", "reviews", "connections")


def _column(value: ColumnElement | int) -> ColumnElement:
    return literal(value) if isinstance(value, int) else value


def connected(person_id: int, other: ColumnElement | int) -> ColumnElement[bool]:
    """SQL: `other` is one of this person's connections.

    Written as "is in this person's list": Postgres then looks the list up
    once, instead of searching again for every row (13x faster on a film with
    5,000 reviews)."""
    c = aliased(Connection)
    return _column(other).in_(
        union_all(
            select(c.user_high_id).where(c.user_low_id == person_id, c.status == "accepted"),
            select(c.user_low_id).where(c.user_high_id == person_id, c.status == "accepted"),
        )
    )


def blocked(person_id: int, other: ColumnElement | int) -> ColumnElement[bool]:
    """SQL: either of these two blocked the other."""
    k = aliased(Block)
    return _column(other).in_(
        union_all(
            select(k.blocked_id).where(k.blocker_id == person_id),
            select(k.blocker_id).where(k.blocked_id == person_id),
        )
    )


def visible(viewer_id: int | None, section: Section) -> ColumnElement[bool]:
    """SQL condition on User (which must be in the query): the viewer may see
    this section of that user's data."""
    settings = {User.profile_visibility, getattr(User, f"{section}_visibility")}
    if viewer_id is None:
        return and_(*(s == "public" for s in settings))
    is_connected = connected(viewer_id, User.id)
    open_to_viewer = and_(*(or_(s == "public", and_(s == "connections", is_connected)) for s in settings))
    return or_(User.id == viewer_id, and_(open_to_viewer, ~blocked(viewer_id, User.id)))


def not_blocked(viewer_id: int | None, user_id: ColumnElement) -> ColumnElement[bool]:
    return true() if viewer_id is None else ~blocked(viewer_id, user_id)


def can_see(db: Session, viewer: User | None, owner: User, *sections: Section) -> dict[Section, bool]:
    """{section: may the viewer see it?} for one person, in one query."""
    viewer_id = viewer.id if viewer else None
    row = db.execute(select(*(visible(viewer_id, s) for s in sections)).where(User.id == owner.id)).one()
    answers = dict(zip(sections, row, strict=True))
    rls.opened(db, owner.id, [s for s in sections if answers[s] and s in ("watchlist", "watched", "reviews")])
    return answers


def share_a_connection(a: int, b: int) -> ColumnElement[bool]:
    """SQL: someone is connected to both ("connections of connections")."""
    if a == b:
        return false()
    friend = aliased(User)
    return select(literal(1)).select_from(friend).where(connected(a, friend.id), connected(b, friend.id)).exists()
