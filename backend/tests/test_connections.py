"""Connection requests, declines, removal and blocking."""

from datetime import timedelta

import pytest
from sqlalchemy import select

from app import sessions
from app.models import Block, Connection, Group, GroupInvitation, GroupMember
from tests.helpers_tdd import auth, cheap_hashing, connect, make_user  # noqa: F401


@pytest.fixture
def alice(db):
    return make_user(db, "alice")


@pytest.fixture
def bob(db):
    return make_user(db, "bob")


def ask(client, who, whom):
    return client.put(f"/me/connections/{whom.username}", headers=auth(who))


def accept(client, who, whom):
    return client.post(f"/me/connections/{whom.username}/accept", headers=auth(who))


def end(client, who, whom):
    return client.delete(f"/me/connections/{whom.username}", headers=auth(who))


def block(client, who, whom):
    return client.put(f"/me/blocks/{whom.username}", headers=auth(who))


def relationship(client, who, whom):
    return client.get(f"/users/{whom.username}", headers=auth(who)).json()["relationship"]


def requests(client, who):
    body = client.get("/me/connections/requests", headers=auth(who)).json()
    return {k: [r["person"]["username"] for r in v] for k, v in body.items()}


def row(db):
    db.expire_all()
    return db.scalar(select(Connection))


def test_the_full_lifecycle(client, db, alice, bob):
    assert ask(client, alice, bob).json() == {"relationship": "requested"}
    assert relationship(client, bob, alice) == "wants_to_connect"
    assert requests(client, alice) == {"incoming": [], "outgoing": ["bob"]}
    assert requests(client, bob) == {"incoming": ["alice"], "outgoing": []}
    assert accept(client, bob, alice).json() == {"relationship": "connected"}
    assert accept(client, bob, alice).status_code == 200  # a double click
    assert relationship(client, alice, bob) == "connected"
    assert requests(client, bob) == {"incoming": [], "outgoing": []}
    assert end(client, alice, bob).json() == {"relationship": "none"}
    assert row(db) is None and relationship(client, bob, alice) == "none"
    assert end(client, alice, bob).status_code == 200


def test_asking_twice_changes_nothing(client, db, alice, bob):
    ask(client, alice, bob)
    created = row(db).created_at
    assert ask(client, alice, bob).json() == {"relationship": "requested"}
    assert (row(db).status, row(db).created_at) == ("pending", created)
    assert requests(client, bob)["incoming"] == ["alice"]


def test_asking_someone_who_asked_you_accepts(client, db, alice, bob):
    ask(client, alice, bob)
    assert ask(client, bob, alice).json() == {"relationship": "connected"}
    assert row(db).status == "accepted"


def test_no_request_to_yourself(client, db, alice):
    assert ask(client, alice, alice).status_code == 422
    assert block(client, alice, alice).status_code == 422
    assert row(db) is None


def test_only_the_person_asked_can_accept(client, db, alice, bob):
    assert accept(client, bob, alice).status_code == 404
    ask(client, alice, bob)
    assert accept(client, alice, bob).status_code == 404
    assert row(db).status == "pending"


def test_cancelling_removes_the_request(client, db, alice, bob):
    ask(client, alice, bob)
    end(client, alice, bob)
    assert row(db) is None and requests(client, bob)["incoming"] == []
    assert ask(client, alice, bob).status_code == 200


def decline(client, db, alice, bob):
    ask(client, alice, bob)
    assert end(client, bob, alice).status_code == 200
    assert row(db).status == "declined"


def test_a_declined_person_waits_30_days_and_is_not_told_why(client, db, alice, bob):
    make_user(db, "shy", connect_from="nobody")
    decline(client, db, alice, bob)
    assert relationship(client, alice, bob) == "none"
    assert requests(client, alice) == {"incoming": [], "outgoing": []}
    again = ask(client, alice, bob)
    closed = client.put("/me/connections/shy", headers=auth(alice))
    assert (again.status_code, again.json()) == (closed.status_code, closed.json()) == (403, closed.json())
    assert "declin" not in again.text.lower()
    assert client.get("/users/bob", headers=auth(alice)).json()["can_connect"] is False
    end(client, alice, bob)  # "removing" must not erase the decline
    assert ask(client, alice, bob).status_code == 403

    row(db).responded_at = sessions.now() - timedelta(days=29)
    db.commit()
    assert ask(client, alice, bob).status_code == 403
    row(db).responded_at = sessions.now() - timedelta(days=30, minutes=1)
    db.commit()
    assert ask(client, alice, bob).json() == {"relationship": "requested"}


def test_the_person_who_declined_may_ask_the_other_way(client, db, alice, bob):
    decline(client, db, alice, bob)
    assert ask(client, bob, alice).json() == {"relationship": "requested"}
    assert accept(client, alice, bob).json() == {"relationship": "connected"}


@pytest.mark.parametrize("who_blocks", ["declined person", "decliner"])
def test_block_and_unblock_does_not_reset_the_30_day_wait(client, db, alice, bob, who_blocks):
    decline(client, db, alice, bob)
    blocker, other = (alice, bob) if who_blocks == "declined person" else (bob, alice)
    block(client, blocker, other)
    client.delete(f"/me/blocks/{other.username}", headers=auth(blocker))
    assert ask(client, alice, bob).status_code == 403


@pytest.mark.parametrize(
    ("connect_from", "mutual", "status"),
    [("everyone", False, 200), ("mutuals", False, 403), ("mutuals", True, 200), ("nobody", True, 403)],
)
def test_who_may_send_a_request(client, db, alice, connect_from, mutual, status):
    target = make_user(db, "target", connect_from=connect_from)
    if mutual:
        friend = make_user(db, "friend")
        connect(db, alice, friend)
        connect(db, friend, target)
    assert ask(client, alice, target).status_code == status
    assert client.get("/users/target", headers=auth(alice)).json()["can_connect"] is False  # asked or refused


def test_a_pending_mutual_does_not_count(client, db, alice):
    target, friend = make_user(db, "target", connect_from="mutuals"), make_user(db, "friend")
    connect(db, alice, friend)
    connect(db, friend, target, status="pending")
    assert ask(client, alice, target).status_code == 403


def test_nobody_setting_still_lets_them_ask_others_and_be_answered(client, db, alice):
    shy = make_user(db, "shy", connect_from="nobody")
    assert ask(client, shy, alice).status_code == 200
    assert accept(client, alice, shy).json() == {"relationship": "connected"}


def test_requests_are_rate_limited(client, db, alice, monkeypatch):
    from app import ratelimit

    monkeypatch.setattr("app.routers.connections.REQUESTS", ratelimit.Limit("connect:user", 2, 86400))
    others = [make_user(db, f"p{i}") for i in range(3)]
    assert [ask(client, alice, p).status_code for p in others] == [200, 200, 429]


# ---------- blocking ----------


@pytest.mark.parametrize("state", ["accepted", "pending"])
def test_a_block_ends_the_connection_and_hides_both_ways(client, db, alice, bob, state):
    connect(db, alice, bob, status=state)
    assert block(client, alice, bob).status_code == 204
    assert block(client, alice, bob).status_code == 204
    assert row(db) is None
    for who, whom in ((alice, bob), (bob, alice)):
        assert client.get(f"/users/{whom.username}", headers=auth(who)).status_code == 404
        assert ask(client, who, whom).status_code == 404
        assert accept(client, who, whom).status_code == 404
        assert client.get(f"/users?q={whom.username}", headers=auth(who)).json() == []
        assert requests(client, who) == {"incoming": [], "outgoing": []}
    assert [p["username"] for p in client.get("/me/blocks", headers=auth(alice)).json()] == ["bob"]
    assert client.get("/me/blocks", headers=auth(bob)).json() == []


def test_a_block_withdraws_group_invitations_between_them(client, db, alice, bob):
    group = Group(name="Club")
    db.add(group)
    db.flush()
    db.add(GroupMember(group_id=group.id, user_id=alice.id, role="owner"))
    db.add(GroupInvitation(group_id=group.id, inviter_id=alice.id, invitee_id=bob.id))
    db.commit()
    block(client, bob, alice)
    assert db.scalar(select(GroupInvitation)) is None


def test_unblock_restores_visibility_but_not_the_connection(client, db, alice, bob):
    connect(db, alice, bob)
    block(client, alice, bob)
    client.delete("/me/blocks/bob", headers=auth(bob))  # the blocked person can't undo it
    assert db.scalar(select(Block)) is not None
    assert client.delete("/me/blocks/BOB", headers=auth(alice)).status_code == 204
    assert relationship(client, alice, bob) == "none"
    assert ask(client, bob, alice).status_code == 200


def test_you_can_block_someone_who_blocked_you_first(client, db, alice, bob):
    assert block(client, alice, bob).status_code == 204
    assert block(client, bob, alice).status_code == 204
    assert [p["username"] for p in client.get("/me/blocks", headers=auth(bob)).json()] == ["alice"]
    # Her name and picture stay hidden: she blocked him.
    alice.display_name = "Alice L."
    db.commit()
    assert client.get("/me/blocks", headers=auth(bob)).json()[0]["display_name"] is None
    # Alice changing her mind must not reopen contact: bob's block still holds.
    assert client.delete("/me/blocks/bob", headers=auth(alice)).status_code == 204
    assert ask(client, alice, bob).status_code == 404
    assert client.put("/me/blocks/nobody_here", headers=auth(bob)).status_code == 404


def test_removing_a_connection_ends_open_group_invitations(client, db, alice, bob):
    connect(db, alice, bob)
    group = Group(name="Club", visibility="private")
    db.add(group)
    db.flush()
    db.add(GroupMember(group_id=group.id, user_id=alice.id, role="owner"))
    db.commit()
    invited = client.post(f"/groups/{group.id}/invitations", json={"username": "bob"}, headers=auth(alice))
    assert invited.status_code == 204
    assert end(client, alice, bob).status_code == 200
    assert client.post(f"/groups/{group.id}/join", headers=auth(bob)).status_code == 404


def test_block_and_unblock_does_not_reset_a_declined_request(client, db, alice, bob):
    ask(client, alice, bob)
    client.delete("/me/connections/alice", headers=auth(bob))
    block(client, alice, bob)
    client.delete("/me/blocks/bob", headers=auth(alice))
    assert ask(client, alice, bob).json()["code"] == "cannot_request"


def test_only_connections_of_connections_may_ask(client, db, alice, bob):
    alice.connect_from = "mutuals"
    db.commit()
    assert ask(client, bob, alice).json()["code"] == "cannot_request"
    assert client.get("/users/alice", headers=auth(bob)).json()["can_connect"] is False
    friend = make_user(db, "friend")
    connect(db, alice, friend)
    assert ask(client, bob, alice).status_code == 403  # a friend of only one of them
    connect(db, bob, friend)
    assert client.get("/users/alice", headers=auth(bob)).json()["can_connect"] is True
    assert ask(client, bob, alice).json() == {"relationship": "requested"}


@pytest.mark.parametrize(("method", "url"), [("put", "/me/connections/nobody_here"), ("put", "/me/blocks/nobody_here")])
def test_unknown_people_are_404(client, db, alice, method, url):
    assert client.request(method, url, headers=auth(alice)).status_code == 404


@pytest.mark.parametrize(
    ("method", "url"),
    [
        ("get", "/me/connections/requests"),
        ("put", "/me/connections/x"),
        ("post", "/me/connections/x/accept"),
        ("delete", "/me/connections/x"),
        ("get", "/me/blocks"),
        ("put", "/me/blocks/x"),
        ("delete", "/me/blocks/x"),
    ],
)
def test_connection_routes_need_sign_in(client, method, url):
    assert client.request(method, url).status_code == 401


@pytest.mark.parametrize("url", ["/users/target", "/users/TARGET"])
def test_the_profile_of_a_mutuals_only_person_loads_when_signed_in(client, db, alice, url):
    make_user(db, "target", connect_from="mutuals")
    response = client.get(url, headers=auth(alice))
    assert response.status_code == 200, response.text
    assert response.json()["can_connect"] is False
