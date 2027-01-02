"""Sign-in sessions: rotation, theft detection, devices, password, deletion."""

from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update

from app import ratelimit, sessions
from app.main import app
from app.models import (
    Connection,
    DiaryEntry,
    Group,
    GroupMember,
    Movie,
    MovieReaction,
    Rating,
    RefreshToken,
    Review,
    User,
    WatchlistItem,
)
from app.security import hash_token
from app.storage import LocalStorage, get_storage
from tests.helpers_tdd import PASSWORD, add_activity, auth, cheap_hashing, connect, make_user  # noqa: F401
from tests.test_movies import add_movie


class Device:
    """One browser: its own refresh cookie and access token. Cookies are sent
    by hand, so an OLD token can be replayed."""

    def __init__(self, client, response):
        self.client = client
        assert response.status_code in (200, 201), response.text
        self.take(response)

    def take(self, response):
        self.cookie = response.cookies["rm_refresh"]
        self.headers = {"Authorization": f"Bearer {response.json()['access_token']}"}

    def refresh(self, token=None):
        self.client.cookies.clear()
        response = self.client.post("/auth/refresh", headers={"Cookie": f"rm_refresh={token or self.cookie}"})
        self.client.cookies.clear()
        if response.status_code == 200 and token is None:
            self.take(response)
        return response

    def send(self, method, url, **kwargs):
        self.client.cookies.clear()
        headers = {**self.headers, "Cookie": f"rm_refresh={self.cookie}"}
        response = self.client.request(method, url, headers=headers, **kwargs)
        self.client.cookies.clear()
        return response

    def me(self):
        return self.client.get("/users/me", headers=self.headers).status_code


def register(client, name="alice", agent="Mozilla/5.0 (Windows NT 10.0) Chrome/120"):
    body = {"username": name, "email": f"{name}@example.com", "password": PASSWORD}
    return Device(client, client.post("/auth/register", json=body, headers={"User-Agent": agent}))


def log_in(client, name="alice", password=PASSWORD, agent="Mozilla/5.0 (iPhone) Safari/1"):
    body = {"email": f"{name}@example.com", "password": password}
    return Device(client, client.post("/auth/login", json=body, headers={"User-Agent": agent}))


def token_row(db, raw) -> RefreshToken:
    db.expire_all()
    return db.scalar(select(RefreshToken).where(RefreshToken.token_hash == hash_token(raw)))


def age_revocation(db, raw, seconds=31):
    token_row(db, raw).revoked_at = sessions.now() - timedelta(seconds=seconds)
    db.commit()


# ---------- rotation and reuse ----------


def test_rotation_keeps_the_session_and_its_start(client, db):
    device = register(client)
    first = token_row(db, device.cookie)
    session_id, started = first.session_id, first.session_started_at
    old = device.cookie
    assert device.refresh().status_code == 200
    new = token_row(db, device.cookie)
    assert device.cookie != old
    assert (new.session_id, new.session_started_at) == (session_id, started)
    assert token_row(db, old).replaced is True


def test_only_hashes_are_stored_and_the_cookie_is_protected(client, db):
    response = client.post(
        "/auth/register", json={"username": "alice", "email": "alice@example.com", "password": PASSWORD}
    )
    header = response.headers["set-cookie"].lower()
    assert "httponly" in header and "samesite=lax" in header
    assert response.headers["cache-control"] == "no-store"
    assert db.scalar(select(RefreshToken.token_hash)) != response.cookies["rm_refresh"]


def test_reuse_within_the_grace_is_a_409_and_harms_nothing(client, db):
    device = register(client)
    old = device.cookie
    device.refresh()
    again = device.refresh(token=old)
    assert (again.status_code, again.json()["code"]) == (409, "refresh_superseded")
    assert device.me() == 200 and device.refresh().status_code == 200


def test_reuse_after_the_grace_ends_every_session_and_access_token(client, db):
    device = register(client)
    other = log_in(client)
    stolen = device.cookie
    device.refresh()
    age_revocation(db, stolen)
    assert device.refresh(token=stolen).status_code == 401
    assert (device.me(), other.me()) == (401, 401)
    assert device.refresh().status_code == 401
    assert other.refresh().status_code == 401


def test_a_stolen_token_of_an_ended_session_cannot_sign_you_out_again(client, db):
    device = register(client)
    stolen = device.cookie
    device.refresh()
    age_revocation(db, stolen)
    device.refresh(token=stolen)  # noticed: every session ends
    back = log_in(client)
    for _ in range(2):
        assert device.refresh(token=stolen).status_code == 401
    assert back.me() == 200 and back.refresh().status_code == 200


def test_a_logged_out_token_coming_back_ends_nothing_else(client, db):
    device, other = register(client), log_in(client)
    assert device.send("POST", "/auth/logout").status_code == 204
    age_revocation(db, device.cookie)
    assert device.refresh().status_code == 401
    assert other.me() == 200 and other.refresh().status_code == 200


def test_a_logout_all_token_coming_back_ends_no_newer_session(client, db):
    device = register(client)
    assert device.send("POST", "/auth/logout-all").status_code == 204
    age_revocation(db, device.cookie)
    newer = log_in(client)
    assert device.refresh().status_code == 401
    assert newer.me() == 200 and newer.refresh().status_code == 200


def test_logout_with_an_already_exchanged_token_still_ends_the_session(client, db):
    device = register(client)
    old = device.cookie
    device.refresh()
    client.post("/auth/logout", headers={"Cookie": f"rm_refresh={old}"})
    client.cookies.clear()
    assert device.refresh().status_code == 401


def test_unknown_missing_and_expired_tokens_are_401(client, db):
    device = register(client)
    client.cookies.clear()
    assert client.post("/auth/refresh").status_code == 401
    assert device.refresh(token="nonsense").status_code == 401
    token_row(db, device.cookie).expires_at = sessions.now() - timedelta(seconds=1)
    db.commit()
    assert device.refresh().status_code == 401


# ---------- signing out ----------


def test_logout_all_refuses_access_tokens_immediately(client, db):
    device, other = register(client), log_in(client)
    assert device.send("POST", "/auth/logout-all").status_code == 204
    assert (device.me(), other.me()) == (401, 401)
    assert other.refresh().status_code == 401


def test_password_change_keeps_this_device_and_ends_the_others(client, db):
    device, other = register(client), log_in(client)
    old_headers, old_cookie = dict(device.headers), device.cookie
    body = {"current_password": PASSWORD, "new_password": "a brand new password"}
    response = device.send("POST", "/auth/password", json=body)
    assert response.status_code == 200, response.text
    device.take(response)
    assert device.me() == 200 and device.refresh().status_code == 200
    assert client.get("/users/me", headers=old_headers).status_code == 401
    assert device.refresh(token=old_cookie).status_code == 401
    assert other.me() == 401 and other.refresh().status_code == 401
    assert device.me() == 200  # replaying the dead tokens ended nothing
    old = client.post("/auth/login", json={"email": "alice@example.com", "password": PASSWORD})
    assert old.status_code == 401
    log_in(client, password="a brand new password")


def test_password_change_needs_the_current_password_and_is_limited(client, db):
    device = register(client)
    wrong = {"current_password": "not it at all", "new_password": "a brand new password"}
    codes = []
    for _ in range(11):
        response = device.send("POST", "/auth/password", json=wrong)
        codes.append(response.status_code)
    assert codes == [403] * 10 + [429]
    assert int(response.headers["Retry-After"]) > 0
    right = {"current_password": PASSWORD, "new_password": "a brand new password"}
    assert device.send("POST", "/auth/password", json=right).status_code == 429
    assert device.me() == 200


def test_the_wrong_password_code_and_a_short_new_password(client, db):
    device = register(client)
    body = {"current_password": "not it at all", "new_password": "a brand new password"}
    assert device.send("POST", "/auth/password", json=body).json()["code"] == "wrong_password"
    short = {"current_password": PASSWORD, "new_password": "short"}
    assert device.send("POST", "/auth/password", json=short).status_code == 422


@pytest.mark.parametrize(
    ("method", "url"),
    [
        ("POST", "/auth/password"),
        ("GET", "/auth/sessions"),
        ("DELETE", "/auth/sessions/00000000-0000-0000-0000-000000000000"),
        ("POST", "/auth/logout-all"),
        ("POST", "/auth/delete-account"),
    ],
)
def test_account_routes_need_sign_in(client, method, url):
    assert client.request(method, url, json={}).status_code == 401


# ---------- devices ----------


def test_sessions_list_marks_this_device_first(client, db):
    device, other = register(client), log_in(client)
    found = device.send("GET", "/auth/sessions").json()
    assert [(s["device"], s["current"]) for s in found] == [("Chrome on Windows", True), ("Safari on iPhone", False)]
    assert [s["current"] for s in other.send("GET", "/auth/sessions").json()] == [True, False]


def test_ending_one_device_leaves_the_rest(client, db):
    device, other = register(client), log_in(client)
    target = next(s for s in device.send("GET", "/auth/sessions").json() if not s["current"])
    assert device.send("DELETE", f"/auth/sessions/{target['id']}").status_code == 204
    assert other.refresh().status_code == 401
    assert device.refresh().status_code == 200
    assert len(device.send("GET", "/auth/sessions").json()) == 1


def test_nobody_can_end_someone_elses_session(client, db):
    alice, bob = register(client), register(client, "bob")
    alices = alice.send("GET", "/auth/sessions").json()[0]["id"]
    assert bob.send("DELETE", f"/auth/sessions/{alices}").status_code == 204  # says nothing either way
    assert alice.refresh().status_code == 200
    assert [s["id"] for s in bob.send("GET", "/auth/sessions").json()] != [alices]


def test_a_session_ends_180_days_after_sign_in(client, db):
    device = register(client)
    token_row(db, device.cookie).session_started_at = sessions.now() - timedelta(days=179)
    db.commit()
    assert device.refresh().status_code == 200
    capped = token_row(db, device.cookie)
    assert capped.expires_at - capped.session_started_at <= timedelta(days=180)
    db.execute(update(RefreshToken).values(session_started_at=sessions.now() - timedelta(days=181)))
    db.commit()
    assert device.refresh().status_code == 200  # the last token it can ever get...
    assert device.refresh().status_code == 401  # ...is already expired


# ---------- deleting the account ----------


@pytest.fixture
def storage(tmp_path, client, monkeypatch):
    store = LocalStorage(str(tmp_path))
    monkeypatch.setattr("app.storage._configured", lambda: store)  # what the job queue uses
    app.dependency_overrides[get_storage] = lambda: store
    return store


def delete(client, user, password=PASSWORD):
    return client.post("/auth/delete-account", json={"password": password}, headers=auth(user))


def make_group(db, owner, *members):
    group = Group(name="Club", visibility="public")
    db.add(group)
    db.flush()
    db.add(GroupMember(group_id=group.id, user_id=owner.id, role="owner"))
    for user, role, age in members:
        joined = sessions.now() - timedelta(days=age)
        db.add(GroupMember(group_id=group.id, user_id=user.id, role=role, joined_at=joined))
    db.commit()
    return group.id


def role_of(db, group_id, user_id):
    return db.scalar(select(GroupMember.role).where(GroupMember.group_id == group_id, GroupMember.user_id == user_id))


def test_deleting_needs_the_password(client, db, storage):
    user = make_user(db, "alice", password=PASSWORD)
    response = delete(client, user, "not it at all")
    assert (response.status_code, response.json()["code"]) == (403, "wrong_password")
    assert db.scalar(select(func.count()).select_from(User)) == 1


def test_deleting_removes_everything_and_corrects_the_counters(client, db, storage):
    alice, bob = make_user(db, "alice", password=PASSWORD), make_user(db, "bob")
    film = add_movie(db, "Heat")
    add_activity(db, alice, film)
    add_activity(db, bob, film, rating=4)
    db.add(MovieReaction(user_id=alice.id, movie_id=film.id, value=1))
    connect(db, alice, bob)
    storage.put("a" * 32 + ".webp", b"picture", "image/webp")
    alice.avatar_key = "a" * 32 + ".webp"
    db.commit()
    alice_id, headers, film_id = alice.id, auth(alice), film.id

    assert delete(client, alice).status_code == 204

    db.expire_all()
    film = db.get(Movie, film_id)
    counters = (film.rating_count, film.rating_sum, film.review_count, film.like_count)
    assert counters == (1, 4, 1, 0)
    for model in (Rating, Review, DiaryEntry, WatchlistItem):
        assert db.scalar(select(func.count()).select_from(model).where(model.user_id == alice_id)) == 0
    assert db.scalar(select(func.count()).select_from(MovieReaction)) == 0
    assert db.scalar(select(func.count()).select_from(Connection)) == 0
    assert storage.get("a" * 32 + ".webp") is None
    assert client.get("/users/me", headers=headers).status_code == 401
    assert client.get("/users/alice").status_code == 404


def test_deleting_an_owner_hands_groups_to_the_oldest_admin_then_member(client, db, storage):
    owner = make_user(db, "owner", password=PASSWORD)
    young_admin, old_admin, oldest_member, newer = (make_user(db, n) for n in ("ya", "oa", "om", "nm"))
    with_admins = make_group(
        db, owner, (oldest_member, "member", 90), (young_admin, "admin", 5), (old_admin, "admin", 30)
    )
    only_members = make_group(db, owner, (newer, "member", 1), (oldest_member, "member", 50))
    empty = make_group(db, owner)
    assert delete(client, owner).status_code == 204
    db.expire_all()
    assert role_of(db, with_admins, old_admin.id) == "owner"
    assert role_of(db, with_admins, young_admin.id) == "admin"
    assert role_of(db, only_members, oldest_member.id) == "owner"
    assert role_of(db, only_members, newer.id) == "member"
    assert db.get(Group, empty) is None
    assert db.get(Group, with_admins) is not None


def test_a_failed_delete_keeps_the_picture(client, db, storage, monkeypatch):
    user = make_user(db, "alice", password=PASSWORD, avatar_key="a" * 32 + ".webp")
    storage.put(user.avatar_key, b"picture", "image/webp")

    def boom(*args):
        raise RuntimeError("boom")

    monkeypatch.setattr("app.group_rules.hand_over_or_delete", boom)
    response = TestClient(app, raise_server_exceptions=False).post(
        "/auth/delete-account", json={"password": PASSWORD}, headers=auth(user)
    )
    assert response.status_code == 500
    assert storage.get("a" * 32 + ".webp") == b"picture"


# ---------- how many rows one account can have ----------


def token_count(db) -> int:
    return db.scalar(select(func.count()).select_from(RefreshToken))


def test_the_oldest_session_ends_when_there_are_too_many(client, db, monkeypatch):
    monkeypatch.setattr(sessions, "MAX_SESSIONS", 3)
    devices = [register(client), *(log_in(client) for _ in range(4))]
    assert token_count(db) == 3
    assert [d.refresh().status_code for d in devices] == [401, 401, 200, 200, 200]


def test_another_account_is_not_touched_by_the_limit(client, db, monkeypatch):
    monkeypatch.setattr(sessions, "MAX_SESSIONS", 1)
    bob = register(client, "bob")
    register(client, "alice")
    log_in(client, "alice")
    assert bob.refresh().status_code == 200


def test_refreshing_for_ever_keeps_a_bounded_number_of_rows(client, db, monkeypatch):
    monkeypatch.setattr(sessions, "USED_TOKENS_KEPT", 3)
    monkeypatch.setattr(sessions, "USED_TOKENS_FOR", timedelta(0))
    alice, phone = register(client), log_in(client)
    for _ in range(8):
        assert alice.refresh().status_code == 200
    assert token_count(db) == 3 + 1  # the renewed session, and the phone's
    assert phone.refresh().status_code == 200


def test_a_thief_cannot_renew_until_the_owners_token_is_forgotten(client, db, monkeypatch):
    monkeypatch.setattr(sessions, "USED_TOKENS_KEPT", 3)
    owner = register(client)
    stolen = owner.cookie
    thief = Device(client, owner.refresh(stolen))
    for _ in range(10):
        assert thief.refresh().status_code == 200
    age_revocation(db, stolen)
    assert owner.refresh(stolen).status_code == 401  # the alarm
    assert thief.refresh().status_code == 401  # and the thief is out


def test_renewing_has_a_limit_that_does_not_sign_you_out(client, db, monkeypatch):
    monkeypatch.setattr("app.routers.auth.REFRESHES", ratelimit.Limit("refresh:user", 2, 86400))
    alice = register(client)
    assert [alice.refresh().status_code for _ in range(3)] == [200, 200, 429]
    monkeypatch.setattr("app.routers.auth.REFRESHES", ratelimit.Limit("refresh:user", 9, 86400))
    assert alice.refresh().status_code == 200


def test_another_website_cannot_sign_you_out(client, db):
    alice = register(client)
    client.cookies.clear()
    # What a form on another site sends: no cookie, because of SameSite.
    response = client.post("/auth/logout")
    assert response.status_code == 204 and "set-cookie" not in response.headers
    assert alice.refresh().status_code == 200
