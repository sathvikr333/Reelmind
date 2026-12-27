"""Privacy, checked by calling the API directly.

MATRIX: viewer x setting x section. The rule being checked: you always see
your own data; nobody in a block sees the other; otherwise both the profile
and the section must be public, or "connections" while you are connected.
"""

from datetime import UTC, datetime, timedelta

import jwt
import pytest

from app.config import settings
from app.models import Block
from tests.helpers_tdd import PASSWORD, add_activity, auth, cheap_hashing, connect, make_user  # noqa: F401
from tests.test_movies import add_movie

SECTIONS = ("watchlist", "watched", "ratings", "reviews", "connections")
SETTINGS = ("public", "connections", "private")
VIEWERS = ("guest", "stranger", "friend", "owner", "blocked_by_owner", "blocked_the_owner")
BLOCKED = ("blocked_by_owner", "blocked_the_owner")
OPEN = {f"{s}_visibility": "public" for s in ("profile", *SECTIONS)}


@pytest.fixture
def world(db):
    """An owner with something in every section, and one of each viewer."""
    owner = make_user(db, "owner", bio="secret bio", **OPEN)
    people = {name: make_user(db, name) for name in VIEWERS if name not in ("guest", "owner")}
    people.update(guest=None, owner=owner)
    film = add_movie(db, "Heat", runtime_minutes=170, genres=["Crime"])
    add_activity(db, owner, film, review="owner review")
    connect(db, owner, people["friend"])
    db.add(Block(blocker_id=owner.id, blocked_id=people["blocked_by_owner"].id))
    db.add(Block(blocker_id=people["blocked_the_owner"].id, blocked_id=owner.id))
    db.commit()
    return owner, people, film


def allowed(viewer, *values):
    if viewer == "owner":
        return True
    if viewer in BLOCKED:
        return False
    return all(v == "public" or (v == "connections" and viewer == "friend") for v in values)


def set_visibility(db, owner, **values):
    for name, value in values.items():
        setattr(owner, f"{name}_visibility", value)
    db.commit()


def check_every_surface(client, viewer_name, viewer, owner, film, sees):
    """`sees` = {section: bool}. Looks at every place that section shows up."""
    headers = auth(viewer) if viewer else {}

    def get(url):
        return client.get(url, headers=headers)

    if viewer_name in BLOCKED:
        for path in ("", "/watchlist", "/diary", "/reviews", "/connections", "/stats"):
            assert get(f"/users/owner{path}").status_code == 404, (viewer_name, path)
        page = get(f"/movies/{film.id}/reviews").json()
        assert page == {"items": [], "next_cursor": None, "total": 0}, viewer_name
        return

    profile = get("/users/owner")
    assert profile.status_code == 200, viewer_name
    body = profile.json()
    assert "email" not in profile.text and "@example.com" not in profile.text
    assert body["visible"] == sees, viewer_name
    counts = body["counts"]
    for section, names in {
        "watchlist": ("watchlist",),
        "watched": ("films_watched", "diary_entries"),
        "ratings": ("ratings",),
        "reviews": ("reviews",),
        "connections": ("connections",),
    }.items():
        for name in names:
            assert counts[name] == (1 if sees[section] else None), (viewer_name, name)

    watchlist = get("/users/owner/watchlist")
    assert watchlist.status_code == (200 if sees["watchlist"] else 403), viewer_name
    assert ("Heat" in watchlist.text) == sees["watchlist"]

    diary = get("/users/owner/diary")
    assert diary.status_code == (200 if sees["watched"] else 403), viewer_name
    if sees["watched"]:
        assert diary.json()["items"][0]["rating"] == (8 if sees["ratings"] else None), viewer_name
    else:
        assert diary.json()["code"] == "private" and "Heat" not in diary.text

    mine = get("/users/owner/reviews")
    assert mine.status_code == (200 if sees["reviews"] else 403), viewer_name
    if sees["reviews"]:
        assert mine.json()["items"][0]["author_rating"] == (8 if sees["ratings"] else None), viewer_name
    else:
        assert "owner review" not in mine.text

    on_film = get(f"/movies/{film.id}/reviews").json()
    assert on_film["total"] == len(on_film["items"]) == (1 if sees["reviews"] else 0), viewer_name
    if sees["reviews"]:
        assert on_film["items"][0]["author_rating"] == (8 if sees["ratings"] else None), viewer_name

    people = get("/users/owner/connections")
    assert people.status_code == (200 if sees["connections"] else 403), viewer_name
    assert ("friend" in people.text) == sees["connections"]

    stats = get("/users/owner/stats").json()
    assert sorted(stats["hidden"]) == sorted(s for s in ("watched", "ratings", "reviews") if not sees[s])
    watched = (stats["films_watched"], stats["diary_entries"], stats["watch_minutes"])
    assert watched == ((1, 1, 170) if sees["watched"] else (0, 0, 0)), viewer_name
    assert bool(stats["top_genres"]) == bool(stats["per_year"]) == sees["watched"]
    assert any(m["entries"] for m in stats["per_month"]) == sees["watched"]
    assert stats["ratings_count"] == (1 if sees["ratings"] else 0), viewer_name
    assert stats["average_rating"] == (8 if sees["ratings"] else None)
    assert sum(stats["rating_distribution"]) == (1 if sees["ratings"] else 0)
    assert stats["reviews_count"] == (1 if sees["reviews"] else 0)


@pytest.mark.parametrize("value", SETTINGS)
@pytest.mark.parametrize("section", SECTIONS)
def test_section_matrix(client, db, world, section, value):
    owner, people, film = world
    set_visibility(db, owner, **{section: value})
    for name, viewer in people.items():
        sees = {s: allowed(name, value if s == section else "public") for s in SECTIONS}
        check_every_surface(client, name, viewer, owner, film, sees)


@pytest.mark.parametrize("value", SETTINGS)
def test_the_profile_setting_closes_everything(client, db, world, value):
    owner, people, film = world
    set_visibility(db, owner, profile=value)
    for name, viewer in people.items():
        is_open = allowed(name, value)
        check_every_surface(client, name, viewer, owner, film, {s: is_open for s in SECTIONS})
        if name in BLOCKED:
            continue
        body = client.get("/users/owner", headers=auth(viewer) if viewer else {}).json()
        assert body["restricted"] is (not is_open), name
        assert body["bio"] == ("secret bio" if is_open else None), name
        assert (body["joined"] is not None) is is_open, name


def test_a_pending_request_is_not_a_connection(client, db, world):
    owner, people, film = world
    connect(db, owner, people["stranger"], status="pending")
    set_visibility(db, owner, profile="connections")
    assert client.get("/users/owner/reviews", headers=auth(people["stranger"])).status_code == 403


def test_changes_apply_on_the_very_next_request(client, db, world):
    owner, people, film = world
    viewer = auth(people["stranger"])
    for value, status in (("private", 403), ("public", 200), ("connections", 403)):
        change = client.patch("/me/settings/privacy", json={"watched_visibility": value}, headers=auth(owner))
        assert change.status_code == 200 and change.json()["watched_visibility"] == value
        assert client.get("/users/owner/diary", headers=viewer).status_code == status


def test_an_expired_or_forged_token_on_a_public_page_is_401(client, db, world):
    owner, people, film = world
    past = datetime.now(UTC) - timedelta(hours=1)
    claims = {"sub": str(owner.id), "iat": past, "exp": past + timedelta(minutes=15), "type": "access", "ver": 0}
    expired = jwt.encode(claims, settings.jwt_secret, algorithm="HS256")
    forged = jwt.encode({**claims, "exp": datetime.now(UTC) + timedelta(hours=1)}, "z" * 64, algorithm="HS256")
    urls = [f"/users/owner{p}" for p in ("", "/watchlist", "/diary", "/reviews", "/connections", "/stats")]
    for token in (expired, forged, "garbage"):
        for url in [*urls, f"/movies/{film.id}/reviews"]:
            response = client.get(url, headers={"Authorization": f"Bearer {token}"})
            assert response.status_code == 401, (url, response.text)


def test_defaults_for_a_new_user(client, db):
    body = {"username": "newbie", "email": "newbie@example.com", "password": PASSWORD}
    token = client.post("/auth/register", json=body).json()["access_token"]
    found = client.get("/me/settings", headers={"Authorization": f"Bearer {token}"}).json()
    assert found["privacy"] == {
        "profile_visibility": "public",
        "watchlist_visibility": "private",
        "watched_visibility": "public",
        "ratings_visibility": "public",
        "reviews_visibility": "public",
        "connections_visibility": "connections",
        "discoverable": True,
        "connect_from": "everyone",
        "invite_from": "connections",
    }
    assert client.get("/users/newbie/watchlist").status_code == 403


@pytest.mark.parametrize(
    "change",
    [
        {"email": "x@example.com"},
        {"token_version": 9},
        {"profile_visibility": None},
        {"profile_visibility": "friends"},
        {"discoverable": None},
        {"discoverable": "maybe"},
        {"connect_from": "nobody_at_all"},
        {"invite_from": "everyone"},
        {"watchlist_visibility": "public", "nope": 1},
    ],
)
def test_privacy_patch_is_validated_and_changes_nothing(client, db, change):
    user = make_user(db, "alice")
    assert client.patch("/me/settings/privacy", json=change, headers=auth(user)).status_code == 422
    db.expire_all()
    assert (user.profile_visibility, user.watchlist_visibility, user.token_version) == ("public", "private", 0)


def test_a_patch_changes_only_what_was_sent(client, db):
    user = make_user(db, "alice", watched_visibility="private")
    out = client.patch("/me/settings/privacy", json={"discoverable": False}, headers=auth(user)).json()
    assert (out["discoverable"], out["watched_visibility"]) == (False, "private")
    assert client.patch("/me/settings/privacy", json={}, headers=auth(user)).status_code == 200


def test_settings_need_sign_in(client):
    assert client.get("/me/settings").status_code == 401
    assert client.patch("/me/settings/privacy", json={}).status_code == 401
    assert client.patch("/me/settings/preferences", json={}).status_code == 401


def test_preferences_merge_and_validate(client, db):
    user = make_user(db, "alice")
    url = "/me/settings/preferences"
    client.patch(url, json={"hide_spoilers": False}, headers=auth(user))
    out = client.patch(url, json={"reduce_motion": True}, headers=auth(user)).json()
    assert (out["hide_spoilers"], out["reduce_motion"], out["autoplay_trailers"]) == (False, True, True)
    for bad in ({"hide_spoilers": None}, {"admin": True}, {"favourite_genres": ["x"] * 21}):
        assert client.patch(url, json=bad, headers=auth(user)).status_code == 422


# ---------- member search ----------


def names(response):
    assert response.status_code == 200, response.text
    return [p["username"] for p in response.json()]


def test_search_respects_discoverable_and_blocks(client, db):
    me = make_user(db, "me_user")
    make_user(db, "finder_open")
    make_user(db, "finder_hidden", discoverable=False)
    blocked, blocker = make_user(db, "finder_blocked"), make_user(db, "finder_blocker")
    db.add(Block(blocker_id=me.id, blocked_id=blocked.id))
    db.add(Block(blocker_id=blocker.id, blocked_id=me.id))
    db.commit()
    assert names(client.get("/users?q=finder", headers=auth(me))) == ["finder_open"]
    assert names(client.get("/users?q=FINDER_HIDDEN", headers=auth(me))) == []
    assert names(client.get("/users?q=me_user", headers=auth(me))) == []
    assert client.get("/users?q=finder").status_code == 401


@pytest.mark.parametrize("query", ["%%", "__", "@@", "  "])
def test_search_cannot_be_used_to_list_everyone(client, db, query):
    """Wildcards, or text that is empty once trimmed, must match nobody."""
    me = make_user(db, "me_user")
    make_user(db, "somebody")
    assert names(client.get("/users", params={"q": query}, headers=auth(me))) == []


def test_connection_lists_leave_out_hidden_and_blocked_people(client, db):
    owner = make_user(db, "owner", connections_visibility="public")
    viewer = make_user(db, "viewer")
    shown, hidden, blocked = make_user(db, "shown"), make_user(db, "hidden", discoverable=False), make_user(db, "foe")
    for person in (shown, hidden, blocked):
        connect(db, owner, person)
    db.add(Block(blocker_id=blocked.id, blocked_id=viewer.id))
    db.commit()

    def listed(user=None):
        response = client.get("/users/owner/connections", headers=auth(user) if user else {})
        return sorted(p["username"] for p in response.json()["items"])

    assert listed(viewer) == ["shown"]
    assert listed() == ["foe", "shown"]
    assert listed(owner) == ["foe", "hidden", "shown"]
    assert listed(hidden) == ["foe", "hidden", "shown"]


def test_anonymous_film_totals_still_count_private_people(client, db, world):
    owner, people, film = world
    set_visibility(db, owner, profile="private")
    db.expire_all()
    assert client.get(f"/movies/{film.id}").json()["rating_count"] == 1
    assert client.get(f"/movies/{film.id}/ratings").json()["counts"][7] == 1
