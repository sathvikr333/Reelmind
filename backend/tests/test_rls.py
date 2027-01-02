"""Row-level security, asked directly: what can a query do that forgot its WHERE?

These play a route with a mistake in it. The rest of the suite shows that
routes WITHOUT mistakes still work under the same rules (tests/conftest.py)."""

import itertools

import pytest
from sqlalchemy import delete, func, insert, literal, select, text, update
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.orm import Session

from app import rls
from app.config import settings
from app.database import Base
from app.models import (
    Block,
    Connection,
    DiaryEntry,
    Group,
    GroupBan,
    GroupEvent,
    GroupInvitation,
    GroupMember,
    GroupMovie,
    Notification,
    Rating,
    Review,
    User,
    WatchlistItem,
)
from app.privacy import visible
from tests.helpers_tdd import make_user
from tests.test_movies import add_movie


@pytest.fixture
def people(db):
    alice, bob, eve = (make_user(db, name) for name in ("alice", "bob", "eve"))
    film = add_movie(db, "Heat")
    for user in (alice, bob):
        db.add_all(
            [
                WatchlistItem(user_id=user.id, movie_id=film.id),
                DiaryEntry(user_id=user.id, movie_id=film.id, watched_on=func.current_date()),
                Review(user_id=user.id, movie_id=film.id, body=user.username),
                Rating(user_id=user.id, movie_id=film.id, rating=7),
            ]
        )
    db.commit()
    return alice, bob, eve, film


@pytest.fixture
def seen_by(db):
    def switch(user):
        db.info.pop(rls._KEY, None)
        rls.act_as(db, user.id if user else 0)
        db.execute(select(literal(1)))  # makes sure a transaction runs
        return db

    yield switch
    db.rollback()
    db.info.pop(rls._KEY, None)
    db.execute(rls._ENTER, {"role": "none", "user_id": ""})


def refused(db: Session, statement, *args) -> bool:
    try:
        with db.begin_nested():
            db.execute(statement, *args)
    except ProgrammingError as error:
        assert error.orig.sqlstate == "42501"  # insufficient_privilege
        return True
    return False


def test_a_forgotten_where_changes_only_your_own_rows(people, seen_by):
    _, bob, _, _ = people
    db = seen_by(bob)
    assert db.execute(update(Rating).values(rating=1)).rowcount == 1
    for model in (Review, WatchlistItem, DiaryEntry, Rating):
        assert db.execute(delete(model)).rowcount == 1
    assert db.execute(update(User).values(bio="hacked")).rowcount == 1


def test_nothing_can_be_written_in_someone_elses_name(people, seen_by):
    alice, bob, eve, film = people
    db = seen_by(eve)
    assert refused(db, insert(Review).values(user_id=alice.id, movie_id=film.id, body="I am Alice"))
    assert refused(db, insert(Rating).values(user_id=eve.id + 100, movie_id=film.id, rating=1))
    assert refused(db, insert(Notification).values(user_id=bob.id, actor_id=alice.id, kind="connection_request"))
    assert refused(
        db,
        insert(Connection).values(user_low_id=alice.id, user_high_id=bob.id, requested_by=alice.id, status="accepted"),
    )
    assert refused(db, insert(Block).values(blocker_id=alice.id, blocked_id=bob.id))


def test_nobody_says_yes_for_the_other_person(db, people, seen_by):
    alice, bob, eve, _ = people
    low, high = sorted((alice.id, eve.id))
    pair = {"user_low_id": low, "user_high_id": high}
    seen_by(eve)
    assert refused(db, insert(Connection).values(**pair, requested_by=eve.id, status="accepted"))
    assert refused(db, insert(Connection).values(**pair, requested_by=alice.id, status="pending"))
    db.execute(insert(Connection).values(**pair, requested_by=eve.id, status="pending"))
    assert refused(db, update(Connection).values(status="accepted"))
    seen_by(alice)
    assert db.execute(update(Connection).values(status="accepted")).rowcount == 1


def test_banned_people_and_admins_cannot_promote_themselves(db, people, seen_by):
    alice, bob, eve, _ = people
    group = Group(name="Films", visibility="public")
    db.add(group)
    db.flush()
    db.add_all(
        [
            GroupMember(group_id=group.id, user_id=alice.id, role="owner"),
            GroupMember(group_id=group.id, user_id=bob.id, role="admin"),
            GroupBan(group_id=group.id, user_id=eve.id),
        ]
    )
    db.commit()
    group_id = group.id
    seen_by(eve)
    assert refused(db, insert(GroupMember).values(group_id=group_id, user_id=eve.id, role="member"))
    seen_by(bob)
    assert refused(db, update(GroupMember).where(GroupMember.user_id == bob.id).values(role="owner"))


def test_guests_change_nothing(people, seen_by):
    db = seen_by(None)
    for model in (Review, Rating, WatchlistItem, DiaryEntry):
        assert db.execute(delete(model)).rowcount == 0
    assert db.execute(update(User).values(bio="hacked")).rowcount == 0


def test_the_policy_and_the_app_agree_about_privacy(db, people, seen_by):
    """Every combination of settings, for a stranger, a connection, a guest,
    someone blocked, and yourself."""
    alice, bob, eve, _ = people
    dan = make_user(db, "dan")
    db.add(Connection(user_low_id=alice.id, user_high_id=bob.id, requested_by=bob.id, status="accepted"))
    db.add(Connection(user_low_id=alice.id, user_high_id=eve.id, requested_by=eve.id, status="pending"))
    db.add(Block(blocker_id=alice.id, blocked_id=dan.id))
    db.commit()
    levels = ("public", "connections", "private")
    checked = 0
    for profile, section in itertools.product(levels, levels):
        db.execute(
            update(User)
            .where(User.id == alice.id)
            .values(
                profile_visibility=profile,
                watchlist_visibility=section,
                watched_visibility=section,
                reviews_visibility=section,
            )
        )
        for viewer in (None, alice, bob, eve, dan):
            for name in ("watchlist", "watched", "reviews"):
                rule = visible(viewer.id if viewer else None, name)
                expected = db.scalar(select(rule).where(User.id == alice.id))
                db.execute(text("SELECT set_config('app.user_id', :id, true)"), {"id": str(viewer.id if viewer else 0)})
                answer = db.scalar(select(func.app_open_to_me(alice.id, name)))
                assert answer == expected, (profile, section, name, viewer and viewer.username)
                checked += 1
    assert checked == 135


def test_a_private_watchlist_and_diary_are_not_readable(db, people, seen_by):
    alice, _, eve, _ = people
    alice.profile_visibility = "private"
    db.commit()
    db = seen_by(eve)
    for model in (WatchlistItem, DiaryEntry, Review):
        assert db.scalar(select(func.count()).select_from(model).where(model.user_id == alice.id)) == 0


def test_what_was_found_open_is_open_for_one_person_and_section_only(db, people, seen_by):
    alice, bob, eve, _ = people
    for user in (alice, bob):
        user.profile_visibility = "private"
    db.commit()
    seen_by(eve)
    rls.opened(db, alice.id, ["watched"])
    assert db.scalars(select(DiaryEntry.user_id)).all() == [alice.id]
    assert db.scalars(select(WatchlistItem.user_id)).all() == []


def test_a_private_group_does_not_exist_for_others(db, people, seen_by):
    alice, bob, eve, film = people
    group = Group(name="Secret", visibility="private")
    db.add(group)
    db.flush()
    db.add_all(
        [
            GroupMember(group_id=group.id, user_id=alice.id, role="owner"),
            GroupMember(group_id=group.id, user_id=bob.id, role="member"),
            GroupMovie(group_id=group.id, movie_id=film.id, added_by=alice.id, note="psst"),
            GroupEvent(group_id=group.id, actor_id=alice.id, kind="created"),
        ]
    )
    db.commit()
    group_id = group.id

    seen_by(eve)
    for model in (Group, GroupMember, GroupMovie, GroupEvent):
        assert db.scalar(select(func.count()).select_from(model)) == 0
    assert refused(db, insert(GroupMember).values(group_id=group_id, user_id=eve.id, role="member"))
    assert refused(db, insert(GroupMovie).values(group_id=group_id, movie_id=film.id, added_by=eve.id))

    seen_by(bob)  # a member, but no admin
    assert db.scalar(select(func.count()).select_from(GroupMovie)) == 1
    assert db.execute(update(GroupMember).values(role="admin")).rowcount == 0
    assert db.execute(delete(Group)).rowcount == 0
    assert refused(db, update(Group).values(name="Mine now"))
    assert db.execute(delete(GroupMember)).rowcount == 1  # only leaving

    seen_by(alice)
    assert db.execute(delete(Group)).rowcount == 1


def test_an_invitation_opens_the_door_but_not_the_room(db, people, seen_by):
    alice, _, eve, film = people
    group = Group(name="Secret", visibility="private")
    db.add(group)
    db.flush()
    db.add(GroupMember(group_id=group.id, user_id=alice.id, role="owner"))
    db.add(GroupMovie(group_id=group.id, movie_id=film.id, added_by=alice.id))
    db.add(GroupInvitation(group_id=group.id, invitee_id=eve.id, inviter_id=alice.id))
    db.commit()
    group_id = group.id
    seen_by(eve)
    assert db.scalar(select(Group.name)) == "Secret"
    assert db.scalar(select(func.count()).select_from(GroupMovie)) == 0
    assert refused(db, insert(GroupMember).values(group_id=group_id, user_id=eve.id, role="owner"))
    assert not refused(db, insert(GroupMember).values(group_id=group_id, user_id=eve.id, role="member"))


@pytest.mark.parametrize(
    "query",
    [
        "SELECT password_hash FROM users",
        "SELECT * FROM refresh_tokens",
        "SELECT * FROM email_tokens",
        "SELECT * FROM two_factor",
        "SELECT * FROM recovery_codes",
        "UPDATE users SET email = 'eve@example.com'",
        "UPDATE users SET password_hash = 'x'",
        "UPDATE users SET token_version = 0",
        "UPDATE feature_flags SET enabled = true",
        "INSERT INTO users (username, email, password_hash) VALUES ('x', 'x', 'x')",
        "DELETE FROM users",
        "DELETE FROM movies",
        "DROP TABLE reviews",
        "ALTER TABLE reviews DISABLE ROW LEVEL SECURITY",
    ],
)
def test_ordinary_requests_cannot_touch_secrets(people, seen_by, query):
    assert refused(seen_by(people[0]), text(query))


def test_every_table_was_thought_about(db):
    """A new table with personal data must not be open by accident."""
    without_policies = {"movies", "genres", "movie_genres", "rate_limit_hits", "feature_flags", "jobs"}
    secret = {"refresh_tokens", "email_tokens", "two_factor", "recovery_codes"}
    protected = set(db.scalars(text("SELECT relname FROM pg_class WHERE relrowsecurity AND relkind = 'r'")))
    tables = set(Base.metadata.tables)
    assert protected == tables - without_policies - secret
    assert set(rls.GRANTS) == tables - secret - {"users"}


def test_it_can_be_switched_off(db, people, monkeypatch):
    monkeypatch.setattr(settings, "row_security", False)
    rls.act_as(db, people[1].id)
    assert db.scalar(text("SELECT current_user")) != rls.ROLE


def test_nothing_is_left_on_the_pooled_connection(engine):
    """The next visitor gets the same connection."""
    with Session(engine) as first:
        rls.act_as(first, 5)
        assert first.execute(text("SELECT current_user, current_setting('app.user_id')")).one() == (rls.ROLE, "5")
        first.commit()
        assert first.scalar(text("SELECT current_user")) == rls.ROLE  # the next transaction too
    with Session(engine) as second:
        role, who = second.execute(text("SELECT current_user, current_setting('app.user_id', true)")).one()
        assert role != rls.ROLE and not who
