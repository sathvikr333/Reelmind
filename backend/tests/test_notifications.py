"""In-app notifications: who gets one, when, and when it goes away."""

import pytest
from sqlalchemy import select

from app.models import Block, Group, GroupMember, Notification
from tests.helpers_tdd import auth, cheap_hashing, connect, make_user  # noqa: F401
from tests.test_movies import add_movie

KINDS = ("connection_request", "connection_accepted", "group_invite", "group_recommendation", "group_activity")


@pytest.fixture
def people(db):
    alice, bob = make_user(db, "alice"), make_user(db, "bob")
    group = Group(name="Club", visibility="private")
    db.add(group)
    db.flush()
    db.add(GroupMember(group_id=group.id, user_id=alice.id, role="owner"))
    db.commit()
    film = add_movie(db, "Heat")
    db.commit()
    return alice, bob, group.id, film.id


def call(client, user, method, url, **kwargs):
    response = client.request(method, url, headers=auth(user), **kwargs)
    assert response.status_code < 300, response.text
    return response


def inbox(client, user, query=""):
    return call(client, user, "GET", f"/me/notifications{query}").json()


def kinds(client, user):
    return [n["kind"] for n in inbox(client, user)["items"]]


def join_bob(db, people):
    _, bob, group_id, _ = people
    db.add(GroupMember(group_id=group_id, user_id=bob.id, role="member"))
    db.commit()


def cause(client, db, people, kind):
    """Alice does the thing that should tell Bob."""
    alice, bob, group_id, film_id = people
    if kind == "connection_request":
        call(client, alice, "PUT", "/me/connections/bob")
    elif kind == "connection_accepted":
        call(client, bob, "PUT", "/me/connections/alice")
        call(client, alice, "POST", "/me/connections/bob/accept")
    elif kind == "group_invite":
        connect(db, alice, bob)
        call(client, alice, "POST", f"/groups/{group_id}/invitations", json={"username": "bob"})
    else:
        join_bob(db, people)
        body = {"recommended": True} if kind == "group_recommendation" else {"on_watchlist": True}
        call(client, alice, "PUT", f"/groups/{group_id}/movies/{film_id}", json=body)


@pytest.mark.parametrize("kind", KINDS)
def test_each_kind_reaches_the_other_person_not_the_actor(client, db, people, kind):
    alice, bob, group_id, film_id = people
    cause(client, db, people, kind)
    found = inbox(client, bob)
    assert [n["kind"] for n in found["items"]] == [kind] and found["unread"] == 1
    item = found["items"][0]
    assert item["actor"]["username"] == "alice" and item["read"] is False
    if kind.startswith("group"):
        assert item["group"] == {"id": group_id, "name": "Club"}
    assert (item["movie"] or {}).get("id") == (film_id if kind in KINDS[3:] else None)
    assert kind not in kinds(client, alice)


@pytest.mark.parametrize("kind", KINDS)
def test_each_preference_switches_only_its_kind_off(client, db, people, kind):
    bob = people[1]
    call(client, bob, "PATCH", "/me/settings/preferences", json={f"notify_{kind}": False})
    cause(client, db, people, kind)
    assert inbox(client, bob) == {"items": [], "next_cursor": None, "unread": 0}


def test_other_preferences_stay_on(client, db, people):
    bob = people[1]
    call(client, bob, "PATCH", "/me/settings/preferences", json={"notify_group_activity": False})
    cause(client, db, people, "connection_request")
    assert kinds(client, bob) == ["connection_request"]


def test_repeating_an_action_does_not_repeat_the_notification(client, db, people):
    alice, bob, group_id, film_id = people
    connect(db, alice, bob)
    for _ in range(3):
        call(client, alice, "POST", f"/groups/{group_id}/invitations", json={"username": "bob"})
    assert kinds(client, bob) == ["group_invite"]
    call(client, bob, "POST", f"/groups/{group_id}/join")
    for _ in range(3):
        call(client, alice, "PUT", f"/groups/{group_id}/movies/{film_id}", json={})
    assert kinds(client, bob) == ["group_recommendation", "group_invite"]


def test_asking_cancelling_and_asking_again_leaves_one(client, db, people):
    alice, bob = people[:2]
    call(client, alice, "PUT", "/me/connections/bob")
    call(client, alice, "DELETE", "/me/connections/bob")
    assert kinds(client, bob) == []
    call(client, alice, "PUT", "/me/connections/bob")
    assert kinds(client, bob) == ["connection_request"]


@pytest.mark.parametrize("who", ["sender cancels", "receiver declines", "receiver accepts"])
def test_an_answered_or_withdrawn_request_disappears(client, db, people, who):
    alice, bob = people[:2]
    call(client, alice, "PUT", "/me/connections/bob")
    if who == "sender cancels":
        call(client, alice, "DELETE", "/me/connections/bob")
    elif who == "receiver declines":
        call(client, bob, "DELETE", "/me/connections/alice")
        assert kinds(client, alice) == []  # no "you were declined"
    else:
        call(client, bob, "POST", "/me/connections/alice/accept")
        assert kinds(client, alice) == ["connection_accepted"]
    assert kinds(client, bob) == []


def test_mutual_requests_tell_the_first_person_it_was_accepted(client, db, people):
    alice, bob = people[:2]
    call(client, alice, "PUT", "/me/connections/bob")
    call(client, bob, "PUT", "/me/connections/alice")
    assert (kinds(client, alice), kinds(client, bob)) == (["connection_accepted"], [])


@pytest.mark.parametrize("how", ["declined", "withdrawn"])
def test_a_declined_or_withdrawn_invitation_disappears(client, db, people, how):
    alice, bob, group_id, _ = people
    cause(client, db, people, "group_invite")
    if how == "declined":
        call(client, bob, "DELETE", f"/me/group-invitations/{group_id}")
    else:
        call(client, alice, "DELETE", f"/groups/{group_id}/invitations/bob")
    assert kinds(client, bob) == []


@pytest.mark.parametrize("how", ["leave", "removed"])
def test_group_notifications_go_when_you_leave(client, db, people, how):
    alice, bob, group_id, _ = people
    cause(client, db, people, "group_recommendation")
    if how == "leave":
        call(client, bob, "POST", f"/groups/{group_id}/leave")
    else:
        call(client, alice, "DELETE", f"/groups/{group_id}/members/bob")
    assert inbox(client, bob)["unread"] == 0 and kinds(client, bob) == []
    cause_again = select(Notification).where(Notification.user_id == bob.id)
    assert db.scalar(cause_again) is None


def test_blocked_people_cannot_notify_and_old_ones_hide(client, db, people):
    alice, bob = people[:2]
    cause(client, db, people, "group_recommendation")
    db.add(Block(blocker_id=bob.id, blocked_id=alice.id))
    db.commit()
    assert inbox(client, bob) == {"items": [], "next_cursor": None, "unread": 0}


def seed(db, user, actor, n=3):
    rows = [Notification(user_id=user.id, actor_id=actor.id, kind="connection_request") for _ in range(n)]
    db.add_all(rows)
    db.commit()
    return [r.id for r in rows]


def test_mark_read_up_to_leaves_newer_ones_unread(client, db, people):
    alice, bob = people[:2]
    ids = seed(db, bob, alice)
    call(client, bob, "POST", f"/me/notifications/read?up_to={ids[1]}")
    found = inbox(client, bob)
    assert [(n["id"], n["read"]) for n in found["items"]] == [(ids[2], False), (ids[1], True), (ids[0], True)]
    assert found["unread"] == 1


def test_you_only_see_and_mark_your_own(client, db, people):
    alice, bob = people[:2]
    ids = seed(db, bob, alice)
    assert inbox(client, alice)["items"] == []
    call(client, alice, "POST", f"/me/notifications/read?up_to={ids[-1]}")
    assert inbox(client, bob)["unread"] == 3


def test_paging(client, db, people):
    alice, bob = people[:2]
    ids = seed(db, bob, alice, 5)
    first = inbox(client, bob, "?limit=2")
    second = inbox(client, bob, f"?limit=2&cursor={first['next_cursor']}")
    third = inbox(client, bob, f"?limit=2&cursor={second['next_cursor']}")
    assert [n["id"] for page in (first, second, third) for n in page["items"]] == ids[::-1]
    assert third["next_cursor"] is None and first["unread"] == 5


def test_validation_and_sign_in(client, db, people):
    bob = people[1]
    for url in ("/me/notifications?limit=0", "/me/notifications?limit=51"):
        assert client.get(url, headers=auth(bob)).status_code == 422
    assert client.get("/me/notifications?cursor=junk", headers=auth(bob)).status_code == 400
    assert client.post("/me/notifications/read", headers=auth(bob)).status_code == 422
    assert client.get("/me/notifications").status_code == 401
    assert client.post("/me/notifications/read?up_to=1").status_code == 401
