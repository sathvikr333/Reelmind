"""Accounts: register, log in, refresh rotation, log out, /users/me."""

from datetime import UTC, datetime, timedelta

import jwt
import pytest

from app.config import settings
from app.models import RefreshToken, User
from app.routers import auth as auth_router

ALICE = {"username": "alice", "email": "Alice@Example.com", "password": "correct horse battery"}


def register(client, **overrides):
    return client.post("/auth/register", json={**ALICE, **overrides})


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def use_cookie(client, raw):
    """Make the client send exactly this refresh cookie next."""
    client.cookies.clear()
    client.cookies.set("rm_refresh", raw)


# ---------- register ----------


def test_register_creates_account_signs_in_and_hides_the_hash(client, db):
    response = register(client)
    assert response.status_code == 201
    body = response.json()
    assert body["user"]["username"] == "alice"
    assert body["user"]["email"] == "alice@example.com"  # lowercased
    assert "password" not in str(body)  # neither the password nor its hash
    assert body["access_token"] and body["expires_in"] == settings.access_token_minutes * 60

    cookie = response.headers["set-cookie"].lower()
    assert "rm_refresh=" in cookie and "httponly" in cookie and "path=/auth" in cookie

    stored = db.query(User).one()
    assert stored.password_hash.startswith("$argon2id$")  # hashed, never plain
    # Only the token's hash is stored, not the cookie value itself.
    raw = client.cookies.get("rm_refresh")
    assert db.query(RefreshToken).one().token_hash != raw


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"email": "ALICE@example.com", "username": "other"}, "email"),
        ({"email": "b@example.com", "username": "ALICE"}, "username"),
    ],
)
def test_duplicate_email_or_username_is_409(client, change, message):
    register(client)
    response = register(client, **change)
    assert response.status_code == 409
    assert message in response.json()["detail"]


@pytest.mark.parametrize(
    "bad",
    [{"password": "short"}, {"email": "not-an-email"}, {"username": "a b"}, {"username": "x"}, {"password": "p" * 129}],
)
def test_invalid_registration_is_422(client, bad):
    assert register(client, **bad).status_code == 422


# ---------- login ----------


def test_login_with_any_email_case(client):
    register(client)
    response = client.post("/auth/login", json={"email": "ALICE@example.COM", "password": ALICE["password"]})
    assert response.status_code == 200
    assert response.json()["user"]["username"] == "alice"


def test_wrong_password_and_unknown_email_get_the_same_answer(client):
    register(client)
    wrong = client.post("/auth/login", json={"email": ALICE["email"], "password": "nope nope nope"})
    unknown = client.post("/auth/login", json={"email": "nobody@example.com", "password": "nope nope nope"})
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()  # no hint which emails exist


# ---------- access token ----------


def test_users_me_needs_a_valid_token(client):
    token = register(client).json()["access_token"]
    assert client.get("/users/me", headers=bearer(token)).json()["username"] == "alice"
    assert client.get("/users/me").status_code == 401
    assert client.get("/users/me", headers=bearer("garbage")).status_code == 401


def test_expired_or_forged_tokens_are_rejected(client):
    user_id = register(client).json()["user"]["id"]
    past = datetime.now(UTC) - timedelta(minutes=1)
    expired = jwt.encode({"sub": str(user_id), "exp": past, "type": "access"}, settings.jwt_secret, algorithm="HS256")
    forged = jwt.encode({"sub": str(user_id), "type": "access"}, "someone-elses-secret", algorithm="HS256")
    unsigned = jwt.encode({"sub": str(user_id), "type": "access"}, None, algorithm="none")
    for token in (expired, forged, unsigned):
        assert client.get("/users/me", headers=bearer(token)).status_code == 401


# ---------- refresh and logout ----------


def test_refresh_rotates_the_cookie_and_returns_a_new_access_token(client, db):
    register(client)
    first = client.cookies.get("rm_refresh")

    response = client.post("/auth/refresh")
    assert response.status_code == 200
    assert client.get("/users/me", headers=bearer(response.json()["access_token"])).status_code == 200
    assert client.cookies.get("rm_refresh") != first  # a new token each time
    assert db.query(RefreshToken).filter(RefreshToken.revoked_at.is_(None)).count() == 1


def test_reusing_an_old_refresh_token_logs_out_every_session(client, db, monkeypatch):
    # Negative, not 0: Windows clocks can return the same instant twice, and
    # "elapsed > 0" would then be False and the test would fail at random.
    monkeypatch.setattr(auth_router, "REUSE_GRACE", timedelta(seconds=-1))  # no race window
    register(client)
    stolen = client.cookies.get("rm_refresh")
    client.post("/auth/refresh")  # the real user refreshes: `stolen` is now used up
    current = client.cookies.get("rm_refresh")

    use_cookie(client, stolen)  # the thief tries the copy
    assert client.post("/auth/refresh").status_code == 401

    use_cookie(client, current)  # ...and the real user's session died too
    assert client.post("/auth/refresh").status_code == 401


def test_two_tabs_refreshing_at_once_is_not_treated_as_theft(client):
    register(client)
    shared = client.cookies.get("rm_refresh")
    client.post("/auth/refresh")  # tab 1 wins
    newest = client.cookies.get("rm_refresh")

    use_cookie(client, shared)  # tab 2 sent the same cookie a moment later
    late = client.post("/auth/refresh")
    assert (late.status_code, late.json()["code"]) == (409, "refresh_superseded")  # "try again", not "signed out"

    use_cookie(client, newest)  # within the grace window: tab 1's session survives
    assert client.post("/auth/refresh").status_code == 200


def test_logout_revokes_the_session(client):
    register(client)
    raw = client.cookies.get("rm_refresh")
    assert client.post("/auth/logout").status_code == 204
    use_cookie(client, raw)
    assert client.post("/auth/refresh").status_code == 401


def test_refresh_without_cookie_is_401(client):
    assert client.post("/auth/refresh").status_code == 401


def test_unknown_email_still_runs_the_slow_password_check(client, monkeypatch):
    """Timing attack guard: if the hash check were skipped for unknown
    emails, those answers would come back faster, revealing which emails
    have accounts. Every login attempt must hash exactly once."""
    calls = []
    real = auth_router.verify_password

    def counting(password_hash, password):
        calls.append(password_hash)
        return real(password_hash, password)

    monkeypatch.setattr(auth_router, "verify_password", counting)
    response = client.post("/auth/login", json={"email": "nobody@example.com", "password": "whatever123"})
    assert response.status_code == 401
    assert calls == [None]  # called, with "no such user"
