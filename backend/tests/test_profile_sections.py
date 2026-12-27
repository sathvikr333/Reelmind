"""Profile sections (ratings, watchlist pages) and editing your own profile."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.exc import IntegrityError

from app import ratelimit
from app.models import Block, Rating, WatchlistItem
from tests.helpers_tdd import PASSWORD, add_activity, auth, cheap_hashing, connect, make_user  # noqa: F401
from tests.test_movies import add_movie


@pytest.fixture
def alice(db):
    return make_user(db, "alice")


@pytest.fixture
def bob(db):
    return make_user(db, "bob")


def ratings(client, username, viewer=None, **params):
    return client.get(f"/users/{username}/ratings", params=params, headers=auth(viewer) if viewer else {})


def edit(client, user, **body):
    return client.patch("/users/me", json=body, headers=auth(user))


# ---------- ratings ----------


def test_a_profile_lists_the_ratings_of_its_owner_not_of_the_viewer(client, db, alice, bob):
    heat, up = add_movie(db, "Heat", release_year=1995), add_movie(db, "Up")
    add_activity(db, alice, heat, rating=9)
    add_activity(db, bob, up, rating=3)
    for viewer in (None, alice, bob):
        [item] = ratings(client, "ALICE", viewer).json()["items"]
        assert (item["movie"]["title"], item["movie"]["id"], item["rating"]) == ("Heat", heat.id, 9)
        assert set(item) == {"rating", "rated_at", "movie"}
        [review] = client.get("/users/alice/reviews", headers=auth(viewer) if viewer else {}).json()["items"]
        assert review["movie"]["title"] == "Heat"


def test_ratings_come_newest_first_in_pages_without_gaps_or_repeats(client, db, alice):
    same_moment = datetime(2026, 1, 1, tzinfo=UTC)
    for i in range(7):
        # Several at the very same time: the id must break the tie.
        when = same_moment + timedelta(days=i // 3)
        db.add(Rating(user_id=alice.id, movie_id=add_movie(db, f"F{i}").id, rating=5, updated_at=when))
        db.flush()
    db.commit()
    seen, cursor = [], None
    for _ in range(4):
        page = ratings(client, "alice", limit=2, **({"cursor": cursor} if cursor else {})).json()
        seen += [item["movie"]["title"] for item in page["items"]]
        cursor = page["next_cursor"]
    assert seen == [f"F{i}" for i in reversed(range(7))] and cursor is None


def test_nobody_rated_nothing_and_bad_input(client, db, alice):
    assert ratings(client, "alice").json() == {"items": [], "next_cursor": None}
    assert ratings(client, "nobody_here").status_code == 404
    assert ratings(client, "alice", cursor="junk").status_code == 400
    assert ratings(client, "alice", limit=1000).status_code == 422


@pytest.mark.parametrize("section", ["ratings", "watchlist", "reviews"])
@pytest.mark.parametrize(
    ("setting", "stranger", "friend"), [("public", 200, 200), ("connections", 403, 200), ("private", 403, 403)]
)
def test_each_section_follows_its_own_privacy_setting(client, db, alice, bob, section, setting, stranger, friend):
    amy = make_user(db, "amy")
    connect(db, alice, amy)
    setattr(alice, f"{section}_visibility", setting)
    db.commit()
    add_activity(db, alice, add_movie(db, "Heat"))
    url = f"/users/alice/{section}"
    assert client.get(url).status_code == stranger
    assert client.get(url, headers=auth(bob)).status_code == stranger
    assert client.get(url, headers=auth(amy)).status_code == friend
    assert client.get(url, headers=auth(alice)).status_code == 200  # always your own


def test_a_blocked_person_gets_404(client, db, alice, bob):
    db.add(Block(blocker_id=alice.id, blocked_id=bob.id))
    db.commit()
    assert ratings(client, "alice", bob).status_code == 404


def test_the_watchlist_can_be_read_in_parts(client, db, alice):
    alice.watchlist_visibility = "public"
    for i in range(5):
        db.add(WatchlistItem(user_id=alice.id, movie_id=add_movie(db, f"F{i}").id))
        db.flush()
    db.commit()
    parts = [client.get("/users/alice/watchlist", params={"limit": 2, "offset": o}).json() for o in (0, 2, 4, 6)]
    assert [[m["title"] for m in part] for part in parts] == [["F4", "F3"], ["F2", "F1"], ["F0"], []]
    assert client.get("/users/alice/watchlist", params={"offset": -1}).status_code == 422


# ---------- editing ----------


def test_a_new_username_keeps_you_signed_in_and_moves_the_profile(client, db, alice):
    assert edit(client, alice, username="  alice_b ").json()["username"] == "alice_b"
    assert client.get("/users/me", headers=auth(alice)).json()["username"] == "alice_b"
    assert client.get("/users/alice_b").status_code == 200
    assert client.get("/users/alice").status_code == 404
    assert edit(client, alice, username="Alice_B").json()["username"] == "Alice_B"  # only the capitals


@pytest.mark.parametrize("name", ["bob", "BOB"])
def test_someone_elses_username_is_refused_and_nothing_else_is_saved(client, db, alice, bob, name):
    response = edit(client, alice, username=name, bio="new")
    assert (response.status_code, response.json()["detail"]) == (409, "That username is taken.")
    me = client.get("/users/alice").json()
    assert (me["username"], me["bio"]) == ("alice", None)


@pytest.mark.parametrize("name", ["", "ab", "a" * 31, "a b c", "a/b/c", "<b>x</b>", "ålice", 123, ["x"]])
def test_an_invalid_username_is_422(client, db, alice, name):
    assert edit(client, alice, username=name).status_code == 422


def test_a_null_username_changes_nothing(client, db, alice):
    assert edit(client, alice, username=None, bio="hi").json()["username"] == "alice"


def test_renaming_is_limited(client, db, alice, monkeypatch):
    monkeypatch.setattr("app.routers.users.RENAMES", ratelimit.Limit("rename:user", 2, 86400))
    assert [edit(client, alice, username=f"name{i}").status_code for i in range(3)] == [200, 200, 429]
    assert edit(client, alice, bio="still works").status_code == 200
    assert edit(client, alice, username="name1").status_code == 200  # unchanged is not a rename


def test_trying_taken_names_counts_so_names_cannot_be_listed(client, db, alice, bob, monkeypatch):
    monkeypatch.setattr("app.routers.users.RENAMES", ratelimit.Limit("rename:user", 2, 86400))
    assert [edit(client, alice, username="bob").status_code for _ in range(3)] == [409, 409, 429]


def test_a_name_taken_in_the_same_instant_is_a_409_not_a_crash(client, db, alice, monkeypatch):
    def too_late():
        raise IntegrityError("UPDATE users", {}, Exception("users_username_lower_key"))

    headers = auth(alice)
    monkeypatch.setattr(db, "commit", too_late)
    response = client.patch("/users/me", json={"username": "bob"}, headers=headers)
    assert (response.status_code, response.json()["detail"]) == (409, "That username is taken.")


def test_extra_fields_cannot_change_another_user_or_your_account(client, db, alice, bob):
    before = (alice.email, alice.password_hash, alice.token_version)
    sent = {
        "id": bob.id,
        "user_id": bob.id,
        "email": "evil@example.com",
        "password_hash": "x",
        "token_version": 99,
        "avatar_key": "../../x",
        "profile_visibility": "private",
        "bio": "mine",
    }
    assert edit(client, alice, **sent).status_code == 200
    db.expire_all()
    assert (alice.email, alice.password_hash, alice.token_version) == before
    assert (alice.bio, alice.avatar_key, alice.profile_visibility) == ("mine", None, "public")
    assert (bob.bio, bob.username) == (None, "bob")
    for url in ("/users/bob", f"/users/{bob.id}"):
        assert client.patch(url, json={"bio": "x"}, headers=auth(alice)).status_code in (404, 405)


def test_editing_leaves_the_privacy_settings_alone(client, db, alice, bob):
    alice.ratings_visibility, alice.watchlist_visibility = "private", "connections"
    db.commit()
    edit(client, alice, username="alice2", display_name="Al", bio="hey")
    db.expire_all()
    assert (alice.ratings_visibility, alice.watchlist_visibility) == ("private", "connections")
    assert ratings(client, "alice2", bob).status_code == 403


@pytest.mark.parametrize(
    ("typed", "saved"),
    [
        ("A\u200bda", "Ada"),
        ("\u202eadA", "adA"),
        ("Ada\n  L", "Ada L"),
        ("\u200b\u3164 ", None),
        ("नमस्ते क्\u200dष", "नमस्ते क्\u200dष"),  # a joiner that this script needs
        ("👩\u200d💻", "👩\u200d💻"),
        ("❤\ufe0f", "❤\ufe0f"),
        ("ad\u200cmin\ufe0f", "admin"),
        ("admin\u034f", "admin"),
    ],
)
def test_invisible_characters_are_taken_out_of_names(client, db, alice, typed, saved):
    assert edit(client, alice, display_name=typed).json()["display_name"] == saved


# ---------- one-click actions ----------


def test_one_click_actions_have_a_shared_limit(client, db, alice, bob, monkeypatch):
    for module in ("ratings", "me"):
        monkeypatch.setattr(f"app.routers.{module}.CLICKS", ratelimit.Limit("click:user", 3, 3600))
    film = add_movie(db, "Heat").id
    calls = [
        ("PUT", f"/movies/{film}/rating", {"rating": 5}),
        ("PUT", f"/movies/{film}/reaction", {"value": "like"}),
        ("PUT", f"/me/watchlist/{film}", None),
        ("DELETE", f"/movies/{film}/rating", None),
    ]
    codes = [client.request(m, url, json=body, headers=auth(alice)).status_code for m, url, body in calls]
    assert codes == [200, 200, 204, 429]
    assert client.request(*calls[0][:2], json={"rating": 5}, headers=auth(bob)).status_code == 200


@pytest.mark.parametrize(
    ("module", "method", "url", "body"),
    [
        ("ratings", "DELETE", "/movies/1/reaction", None),
        ("groups", "PUT", "/groups/1/movies/1/vote", {"value": "like"}),
        ("groups", "DELETE", "/groups/1/movies/1/vote", None),
    ],
)
def test_the_limit_covers_every_one_click_action(client, db, alice, monkeypatch, module, method, url, body):
    monkeypatch.setattr(f"app.routers.{module}.CLICKS", ratelimit.Limit("click:user", 0, 3600))
    assert client.request(method, url, json=body, headers=auth(alice)).status_code == 429
