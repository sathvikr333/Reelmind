"""Groups: a role x action matrix for every route, then behaviour."""

from types import SimpleNamespace

import pytest
from sqlalchemy import func, select

from app import ratelimit
from app.models import (
    Block,
    Group,
    GroupEvent,
    GroupInvitation,
    GroupMember,
    GroupMovie,
    GroupMovieVote,
    Rating,
    Review,
)
from tests.helpers_tdd import auth, cheap_hashing, connect, make_user  # noqa: F401
from tests.test_movies import add_movie

ROLES = ("outsider", "member", "admin", "owner")


def make_world(db, visibility="public"):
    """A group with an actor of each role, two targets, and one shared film."""
    people = {n: make_user(db, n) for n in (*ROLES, "target", "target_admin", "friend")}
    group = Group(name="Club", description="desc", visibility=visibility)
    db.add(group)
    db.flush()
    for name, role in (
        ("owner", "owner"),
        ("admin", "admin"),
        ("member", "member"),
        ("target", "member"),
        ("target_admin", "admin"),
    ):
        db.add(GroupMember(group_id=group.id, user_id=people[name].id, role=role))
    film, other = add_movie(db, "Heat"), add_movie(db, "Up")
    db.add(GroupMovie(group_id=group.id, movie_id=film.id, added_by=people["target"].id, note="see it"))
    for name in ROLES:
        connect(db, people[name], people["friend"])
    db.add(GroupInvitation(group_id=group.id, inviter_id=people["owner"].id, invitee_id=people["target"].id))
    db.commit()
    return SimpleNamespace(id=group.id, film=film.id, other=other.id, **people)


# route -> (method, path, body, {role: status}); None = "404 if private, else 403"
def members_only(ok=200):
    return {"outsider": None, "member": ok, "admin": ok, "owner": ok}


def admins(ok=200):
    return {"outsider": None, "member": 403, "admin": ok, "owner": ok}


def owner_only(ok=200):
    return {"outsider": None, "member": 403, "admin": 403, "owner": ok}


G = "/groups/{id}"
ROUTES = {
    "read": ("GET", G, None, {"outsider": "card", "member": 200, "admin": 200, "owner": 200}),
    "edit": ("PATCH", G, {"name": "New name"}, admins()),
    "delete": ("DELETE", G, None, owner_only(204)),
    "members": ("GET", G + "/members", None, members_only()),
    "join": ("POST", G + "/join", None, {"outsider": "card", "member": 200, "admin": 200, "owner": 200}),
    "leave": ("POST", G + "/leave", None, {"outsider": None, "member": 204, "admin": 204, "owner": 409}),
    "remove member": ("DELETE", G + "/members/target", None, admins(204)),
    "remove admin": ("DELETE", G + "/members/target_admin", None, owner_only(204)),
    "remove owner": (
        "DELETE",
        G + "/members/owner",
        None,
        {"outsider": None, "member": 403, "admin": 403, "owner": 403},
    ),
    "change role": ("PATCH", G + "/members/target", {"role": "admin"}, owner_only()),
    "transfer": ("POST", G + "/transfer", {"username": "target"}, owner_only()),
    "sent invitations": ("GET", G + "/invitations", None, admins()),
    "invite": ("POST", G + "/invitations", {"username": "friend"}, admins(204)),
    "withdraw": ("DELETE", G + "/invitations/target", None, admins(204)),
    "films": ("GET", G + "/movies", None, members_only()),
    "watchlist view": ("GET", G + "/movies?view=watchlist", None, members_only()),
    "share": ("PUT", G + "/movies/{other}", {}, members_only()),
    "remove film": ("DELETE", G + "/movies/{film}", None, admins(204)),
    "vote": ("PUT", G + "/movies/{film}/vote", {"value": "like"}, members_only()),
    "unvote": ("DELETE", G + "/movies/{film}/vote", None, members_only()),
    "opinions": ("GET", G + "/movies/{film}/opinions", None, members_only()),
    "feed": ("GET", G + "/feed", None, members_only()),
}


def send(client, world, user, route):
    method, path, body, _ = ROUTES[route]
    url = path.format(id=world.id, film=world.film, other=world.other)
    return client.request(method, url, json=body, headers=auth(user) if user else {})


@pytest.mark.parametrize("visibility", ["public", "private"])
@pytest.mark.parametrize("role", ROLES)
@pytest.mark.parametrize("route", ROUTES)
def test_permission_matrix(client, db, route, role, visibility):
    world = make_world(db, visibility)
    expected = ROUTES[route][3][role]
    if expected is None:
        expected = 404 if visibility == "private" else 403
    elif expected == "card":
        expected = 404 if visibility == "private" else 200
    response = send(client, world, getattr(world, role), route)
    assert response.status_code == expected, response.text


@pytest.mark.parametrize("route", ROUTES)
def test_every_group_route_needs_sign_in(client, db, route):
    assert send(client, make_world(db), None, route).status_code == 401


@pytest.mark.parametrize("route", ROUTES)
def test_a_private_group_looks_like_a_missing_one(client, db, route):
    world = make_world(db, "private")
    hidden = send(client, world, world.outsider, route)
    world.id = 999999
    missing = send(client, world, world.outsider, route)
    assert (hidden.status_code, hidden.json()) == (missing.status_code, missing.json())


@pytest.fixture
def world(db):
    return make_world(db)


def call(client, user, method, url, **kwargs):
    return client.request(method, url, headers=auth(user), **kwargs)


def roles(db, world):
    db.expire_all()
    rows = db.scalars(select(GroupMember).where(GroupMember.group_id == world.id))
    ids = {getattr(world, n).id: n for n in ("outsider", "member", "admin", "owner", "target", "friend")}
    return {ids.get(m.user_id, "target_admin"): m.role for m in rows}


def test_an_outsider_sees_only_the_card_of_a_public_group(client, db, world):
    card = call(client, world.outsider, "GET", f"/groups/{world.id}").json()
    assert (card["name"], card["member_count"], card["my_role"], card["invited"]) == ("Club", 5, None, False)
    assert set(card) == {
        "id", "name", "description", "visibility", "cover_path", "cover_movie_id",
        "member_count", "my_role", "invited", "created_at",
    }  # fmt: skip
    assert "Heat" not in str(card) and "see it" not in str(card)


def test_discover_and_my_groups(client, db, world):
    def names(user, url):
        body = call(client, user, "GET", url).json()
        return [g["name"] for g in (body["items"] if isinstance(body, dict) else body)]

    assert names(world.outsider, "/groups/discover") == ["Club"]
    assert names(world.member, "/groups/discover") == []
    assert names(world.member, "/groups") == ["Club"]
    assert names(world.outsider, "/groups") == []
    db.add(Group(name="Hidden", visibility="private"))
    db.add(Block(blocker_id=world.owner.id, blocked_id=world.friend.id))
    db.commit()
    assert names(world.outsider, "/groups/discover") == ["Club"]
    assert names(world.friend, "/groups/discover") == []


def test_create_makes_you_the_owner_and_private_by_default(client, db):
    user = make_user(db, "solo")
    made = call(client, user, "POST", "/groups", json={"name": "  Night owls  "}).json()
    assert (made["name"], made["visibility"], made["my_role"], made["member_count"]) == (
        "Night owls", "private", "owner", 1,
    )  # fmt: skip
    for bad in ({"name": "   "}, {"name": "x" * 61}, {"name": "ok", "visibility": "secret"}):
        assert call(client, user, "POST", "/groups", json=bad).status_code == 422
    assert call(client, user, "POST", "/groups", json={"name": "a", "cover_movie_id": 999999}).status_code == 404
    for bad in ({"name": None}, {"visibility": None}, {"owner_id": 1}):
        assert call(client, user, "PATCH", f"/groups/{made['id']}", json=bad).status_code == 422


# ---------- invitations ----------


def invite(client, world, user, username):
    return call(client, user, "POST", f"/groups/{world.id}/invitations", json={"username": username})


def test_only_your_own_connections_can_be_invited(client, db, world):
    response = invite(client, world, world.admin, "outsider")
    assert (response.status_code, response.json()["code"]) == (403, "not_connected")
    connect(db, world.admin, world.outsider, status="pending")
    assert invite(client, world, world.admin, "outsider").status_code == 403
    assert invite(client, world, world.admin, "admin").status_code == 403
    assert invite(client, world, world.admin, "friend").status_code == 204
    assert invite(client, world, world.admin, "friend").status_code == 204


def test_invite_from_nobody_and_existing_members(client, db, world):
    world.friend.invite_from = "nobody"
    db.commit()
    assert invite(client, world, world.admin, "friend").json()["code"] == "cannot_invite"
    connect(db, world.admin, world.member)
    assert invite(client, world, world.admin, "member").status_code == 409


def test_join_a_private_group_by_invitation(client, db):
    world = make_world(db, "private")
    assert invite(client, world, world.owner, "friend").status_code == 204
    pending = call(client, world.friend, "GET", "/me/group-invitations").json()
    assert [(i["group"]["name"], i["invited_by"]["username"]) for i in pending] == [("Club", "owner")]
    card = call(client, world.friend, "GET", f"/groups/{world.id}")
    assert card.status_code == 200 and card.json()["invited"] is True
    assert call(client, world.friend, "GET", f"/groups/{world.id}/movies").status_code == 404
    joined = call(client, world.friend, "POST", f"/groups/{world.id}/join").json()
    assert (joined["my_role"], joined["invited"]) == ("member", False)
    assert call(client, world.friend, "GET", "/me/group-invitations").json() == []
    assert call(client, world.friend, "GET", f"/groups/{world.id}/movies").status_code == 200


@pytest.mark.parametrize("how", ["declined", "withdrawn"])
def test_a_declined_or_withdrawn_invitation_opens_nothing(client, db, how):
    world = make_world(db, "private")
    invite(client, world, world.owner, "friend")
    if how == "declined":
        assert call(client, world.friend, "DELETE", f"/me/group-invitations/{world.id}").status_code == 204
    else:
        call(client, world.admin, "DELETE", f"/groups/{world.id}/invitations/friend")
    assert call(client, world.friend, "GET", f"/groups/{world.id}").status_code == 404
    assert call(client, world.friend, "POST", f"/groups/{world.id}/join").status_code == 404


def test_a_full_group_refuses_more(client, db, world, monkeypatch):
    monkeypatch.setattr("app.group_rules.MAX_MEMBERS", 5)
    assert call(client, world.outsider, "POST", f"/groups/{world.id}/join").status_code == 409


# ---------- roles ----------


def test_the_owner_cannot_leave_and_transfer_makes_them_an_admin(client, db, world):
    stuck = call(client, world.owner, "POST", f"/groups/{world.id}/leave")
    assert stuck.json()["code"] == "owner_must_stay"
    url = f"/groups/{world.id}/transfer"
    assert call(client, world.owner, "POST", url, json={"username": "owner"}).status_code == 200
    assert call(client, world.owner, "POST", url, json={"username": "outsider"}).status_code == 404
    assert call(client, world.owner, "POST", url, json={"username": "member"}).status_code == 200
    now = roles(db, world)
    assert (now["member"], now["owner"]) == ("owner", "admin")
    assert call(client, world.owner, "POST", f"/groups/{world.id}/leave").status_code == 204


def test_role_changes_cannot_make_or_unmake_an_owner(client, db, world):
    url = f"/groups/{world.id}/members/"
    assert call(client, world.owner, "PATCH", url + "member", json={"role": "owner"}).status_code == 422
    assert call(client, world.owner, "PATCH", url + "owner", json={"role": "member"}).status_code == 409
    assert call(client, world.owner, "PATCH", url + "outsider", json={"role": "admin"}).status_code == 404
    assert roles(db, world)["owner"] == "owner"


def test_an_admin_cannot_remove_themselves_through_remove(client, db, world):
    assert call(client, world.admin, "DELETE", f"/groups/{world.id}/members/admin").status_code == 403


# ---------- films ----------


def films(client, world, user, view="recommended"):
    return call(client, user, "GET", f"/groups/{world.id}/movies?view={view}").json()["items"]


def share(client, world, user, movie_id, **body):
    return call(client, user, "PUT", f"/groups/{world.id}/movies/{movie_id}", json=body)


def test_a_film_appears_once_however_often_it_is_shared(client, db, world):
    for user in (world.member, world.admin, world.member):
        assert share(client, world, user, world.other, on_watchlist=True).status_code == 200
    assert db.scalar(select(func.count()).select_from(GroupMovie).where(GroupMovie.movie_id == world.other)) == 1
    assert share(client, world, world.member, 999999).status_code == 404


def test_any_member_uses_the_shared_watchlist(client, db, world):
    assert share(client, world, world.member, world.film, on_watchlist=True).status_code == 200
    assert [f["movie"]["title"] for f in films(client, world, world.admin, "watchlist")] == ["Heat"]
    off = share(client, world, world.member, world.film, on_watchlist=False).json()
    assert (off["on_watchlist"], off["recommended"], off["note"]) == (False, True, "see it")
    assert films(client, world, world.admin, "watchlist") == []


def test_a_film_with_neither_switch_leaves_the_group(client, db, world):
    assert share(client, world, world.member, world.other, recommended=False).status_code == 422
    share(client, world, world.member, world.other, on_watchlist=True)
    gone = share(client, world, world.admin, world.other, on_watchlist=False)
    assert gone.status_code == 200 and gone.json()["on_watchlist"] is False
    assert db.scalar(select(GroupMovie).where(GroupMovie.movie_id == world.other)) is None


@pytest.mark.parametrize(("who", "status"), [("member", 403), ("target", 200), ("admin", 200), ("owner", 200)])
def test_who_may_change_a_note(client, db, world, who, status):
    user = getattr(world, who)
    assert share(client, world, user, world.film, note="edited").status_code == status
    assert films(client, world, world.member)[0]["note"] == ("edited" if status == 200 else "see it")


def test_an_ordinary_member_cannot_withdraw_anothers_recommendation(client, db, world):
    assert share(client, world, world.member, world.film, recommended=False).status_code == 403
    assert share(client, world, world.member, world.film, note="").status_code == 403
    assert films(client, world, world.member)[0]["note"] == "see it"


def test_the_person_who_added_a_film_may_remove_it(client, db, world):
    share(client, world, world.member, world.other)
    assert call(client, world.member, "DELETE", f"/groups/{world.id}/movies/{world.other}").status_code == 204
    assert call(client, world.member, "DELETE", f"/groups/{world.id}/movies/{world.other}").status_code == 204


def test_votes(client, db, world):
    url = f"/groups/{world.id}/movies/{world.film}/vote"
    call(client, world.member, "PUT", url, json={"value": "like"})
    call(client, world.member, "PUT", url, json={"value": "like"})
    out = call(client, world.admin, "PUT", url, json={"value": "dislike"}).json()
    assert (out["likes"], out["dislikes"], out["my_vote"]) == (1, 1, "dislike")
    out = call(client, world.member, "PUT", url, json={"value": "dislike"}).json()
    assert (out["likes"], out["dislikes"]) == (0, 2)
    assert call(client, world.member, "DELETE", url).json()["my_vote"] is None
    assert call(client, world.member, "PUT", url, json={"value": "love"}).status_code == 422
    missing = f"/groups/{world.id}/movies/{world.other}/vote"
    assert call(client, world.member, "PUT", missing, json={"value": "like"}).status_code == 404


@pytest.mark.parametrize("how", ["leave", "removed"])
def test_votes_stop_counting_but_recommendations_stay(client, db, world, how):
    share(client, world, world.member, world.other, note="mine")
    call(client, world.member, "PUT", f"/groups/{world.id}/movies/{world.film}/vote", json={"value": "like"})
    if how == "leave":
        call(client, world.member, "POST", f"/groups/{world.id}/leave")
    else:
        call(client, world.admin, "DELETE", f"/groups/{world.id}/members/member")
    assert db.scalar(select(func.count()).select_from(GroupMovieVote)) == 0
    assert {f["movie"]["title"] for f in films(client, world, world.owner)} == {"Heat", "Up"}


# ---------- privacy and blocks inside a group ----------


def rate(db, world, who, rating, review="words"):
    user = getattr(world, who)
    db.add(Rating(user_id=user.id, movie_id=world.film, rating=rating))
    db.add(Review(user_id=user.id, movie_id=world.film, body=f"{who} {review}"))
    db.commit()


def opinions(client, world, user):
    url = f"/groups/{world.id}/movies/{world.film}/opinions"
    return {o["person"]["username"]: (o["rating"], o["review"]) for o in call(client, user, "GET", url).json()}


def test_opinions_and_averages_respect_each_members_privacy(client, db, world):
    rate(db, world, "owner", 10)
    rate(db, world, "admin", 6)
    rate(db, world, "target", 2)
    rate(db, world, "outsider", 1)
    world.admin.ratings_visibility = "private"
    world.target.profile_visibility = "connections"
    db.commit()
    assert opinions(client, world, world.member) == {"owner": (10, "owner words"), "admin": (None, "admin words")}
    card = films(client, world, world.member)[0]
    assert (card["member_rating_avg"], card["member_rating_count"]) == (10.0, 1)
    own = films(client, world, world.admin)[0]
    assert (own["member_rating_avg"], own["member_rating_count"]) == (8.0, 2)

    connect(db, world.member, world.target)
    assert opinions(client, world, world.member)["target"] == (2, "target words")
    assert films(client, world, world.member)[0]["member_rating_avg"] == 6.0


def test_a_blocked_persons_words_are_hidden(client, db, world):
    rate(db, world, "target", 2)
    share(client, world, world.target, world.other)
    db.add(Block(blocker_id=world.member.id, blocked_id=world.target.id))
    db.commit()
    for film in films(client, world, world.member):
        assert (film["added_by"], film["note"], film["member_rating_count"]) == (None, None, 0)
    assert opinions(client, world, world.member) == {}
    feed = call(client, world.member, "GET", f"/groups/{world.id}/feed").json()["items"]
    assert "target" not in [e["actor"]["username"] for e in feed]
    assert films(client, world, world.owner)[-1]["note"] == "see it"
    listed = call(client, world.member, "GET", f"/groups/{world.id}/members").json()
    assert "target" in [m["person"]["username"] for m in listed]


# ---------- feed and deletion ----------


def test_the_feed_records_what_happened_and_pages(client, db, world):
    call(client, world.outsider, "POST", f"/groups/{world.id}/join")
    share(client, world, world.outsider, world.other)
    share(client, world, world.outsider, world.other)  # a repeat adds nothing
    share(client, world, world.member, world.film, on_watchlist=True)
    call(client, world.outsider, "POST", f"/groups/{world.id}/leave")
    url = f"/groups/{world.id}/feed?limit=3"
    first = call(client, world.owner, "GET", url).json()
    assert [e["kind"] for e in first["items"]] == ["left", "watchlisted", "recommended"]
    rest = call(client, world.owner, "GET", f"{url}&cursor={first['next_cursor']}").json()
    assert [e["kind"] for e in rest["items"]] == ["joined"] and rest["next_cursor"] is None


def test_deleting_a_group_removes_everything_in_it(client, db, world):
    share(client, world, world.member, world.other)
    call(client, world.member, "PUT", f"/groups/{world.id}/movies/{world.film}/vote", json={"value": "like"})
    assert call(client, world.owner, "DELETE", f"/groups/{world.id}").status_code == 204
    for model in (Group, GroupMember, GroupMovie, GroupMovieVote, GroupEvent, GroupInvitation):
        assert db.scalar(select(func.count()).select_from(model)) == 0, model.__name__


# ---------- who comes back, and on whose word ----------


def test_someone_removed_needs_an_invitation_to_return(client, db):
    world = make_world(db, "public")
    assert call(client, world.admin, "DELETE", f"/groups/{world.id}/members/member").status_code == 204
    refused = call(client, world.member, "POST", f"/groups/{world.id}/join")
    assert (refused.status_code, refused.json()["code"]) == (403, "removed")
    connect(db, world.admin, world.member)
    assert invite(client, world, world.admin, "member").status_code == 204
    assert call(client, world.member, "POST", f"/groups/{world.id}/join").status_code == 200
    # The invitation settled it: leaving and rejoining works again.
    assert call(client, world.member, "POST", f"/groups/{world.id}/leave").status_code == 204
    assert call(client, world.member, "POST", f"/groups/{world.id}/join").status_code == 200


@pytest.mark.parametrize("how", ["removed", "demoted", "left"])
def test_invitations_end_with_the_admin_who_sent_them(client, db, how):
    world = make_world(db, "private")
    assert invite(client, world, world.admin, "friend").status_code == 204
    member = f"/groups/{world.id}/members/admin"
    if how == "removed":
        call(client, world.owner, "DELETE", member)
    elif how == "demoted":
        call(client, world.owner, "PATCH", member, json={"role": "member"})
    else:
        call(client, world.admin, "POST", f"/groups/{world.id}/leave")
    assert call(client, world.friend, "POST", f"/groups/{world.id}/join").status_code == 404


def test_only_the_owner_makes_a_group_public(client, db):
    world = make_world(db, "private")
    url = f"/groups/{world.id}"
    assert call(client, world.admin, "PATCH", url, json={"visibility": "public"}).status_code == 403
    assert call(client, world.admin, "PATCH", url, json={"visibility": "private", "name": "New"}).status_code == 200
    assert call(client, world.owner, "PATCH", url, json={"visibility": "public"}).json()["visibility"] == "public"


def test_recommending_the_same_film_again_and_again_notifies_once(client, db):
    world = make_world(db)
    url = f"/groups/{world.id}/movies/{world.other}"
    for _ in range(3):
        assert call(client, world.member, "PUT", url, json={"recommended": True}).json()["recommended"] is True
        assert call(client, world.member, "PUT", url, json={"recommended": False}).json()["recommended"] is False
    got = call(client, world.owner, "GET", "/me/notifications").json()["items"]
    assert [n["kind"] for n in got] == ["group_recommendation"]


def test_someone_blocked_by_the_owner_cannot_join_their_public_group(client, db, world):
    db.add(Block(blocker_id=world.owner.id, blocked_id=world.outsider.id))
    db.commit()
    assert call(client, world.outsider, "POST", f"/groups/{world.id}/join").status_code == 404
    assert "outsider" not in roles(db, world)
    assert call(client, world.friend, "POST", f"/groups/{world.id}/join").status_code == 200


def test_one_member_cannot_flood_the_others_with_notifications(client, db, world, monkeypatch):
    monkeypatch.setattr("app.routers.groups.ANNOUNCE", ratelimit.Limit("group_announce:user", 2, 3600))
    for i in range(4):
        film = add_movie(db, f"Flood {i}")
        assert share(client, world, world.member, film.id, recommended=True).status_code == 200
    got = call(client, world.owner, "GET", "/me/notifications").json()["items"]
    assert len(got) == 2
    assert len(films(client, world, world.owner)) >= 4  # added all the same


@pytest.mark.parametrize("name", ["\u200b\u200b", "\u3164", "\u202e"])
def test_a_group_needs_a_name_people_can_see(client, db, name):
    alice = make_user(db, "alice")
    assert call(client, alice, "POST", "/groups", json={"name": name}).status_code == 422
