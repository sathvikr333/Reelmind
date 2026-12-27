"""Login and sign-up rate limits."""

from app.routers import auth as auth_router
from tests.test_watchlist import sign_up


def login(client, password):
    return client.post("/auth/login", json={"email": "alice@example.com", "password": password})


def test_failed_logins_are_limited_then_even_the_right_password_waits(client):
    sign_up(client, "alice")  # password "long enough pw"
    limit = auth_router.LOGIN_LIMITS[0].max_hits
    for _ in range(limit):
        assert login(client, "wrong password").status_code == 401
    blocked = login(client, "long enough pw")
    assert blocked.status_code == 429
    assert int(blocked.headers["Retry-After"]) > 0


def test_successful_logins_do_not_count(client):
    sign_up(client, "alice")
    for _ in range(auth_router.LOGIN_LIMITS[0].max_hits + 2):
        assert login(client, "long enough pw").status_code == 200


def test_sign_ups_per_ip_are_limited(client, monkeypatch):
    monkeypatch.setattr(auth_router, "REGISTER_LIMIT", auth_router.ratelimit.Limit("register:ip", 2, 3600))
    sign_up(client, "user1")
    sign_up(client, "user2")
    third = client.post(
        "/auth/register", json={"username": "user3", "email": "u3@example.com", "password": "long enough pw"}
    )
    assert third.status_code == 429
