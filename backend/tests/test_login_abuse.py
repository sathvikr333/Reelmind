"""Password guessing: limits per account and IP, and which IP header to believe."""

import pytest
from sqlalchemy import func, select
from starlette.requests import Request

from app import ratelimit
from app.config import settings
from app.models import RateLimitHit
from tests.helpers_tdd import PASSWORD, cheap_hashing, make_user  # noqa: F401

SECRET = "s" * 40


@pytest.fixture(autouse=True)
def proxy(monkeypatch):
    monkeypatch.setattr(settings, "proxy_secret", SECRET)
    monkeypatch.setattr(settings, "trust_cloudflare_ip", False)


def from_ip(ip, **extra):
    return {"x-reelmind-proxy": SECRET, "x-reelmind-client-ip": ip, **extra}


def attempt(client, ip, password="wrong password", email="alice@example.com", headers=None):  # noqa: S107  # noqa: S107
    body = {"email": email, "password": password}
    return client.post("/auth/login", json=body, headers=headers or from_ip(ip))


def test_one_ip_gets_ten_tries_per_account_even_with_the_right_password_after(client, db):
    make_user(db, "alice", password=PASSWORD)
    codes = [attempt(client, "203.0.113.1").status_code for _ in range(10)]
    assert codes == [401] * 10
    blocked = attempt(client, "203.0.113.1", PASSWORD)
    assert blocked.status_code == 429 and int(blocked.headers["Retry-After"]) > 0
    assert attempt(client, "203.0.113.2", PASSWORD).status_code == 200


def test_unknown_email_looks_exactly_like_a_wrong_password(client, db):
    make_user(db, "alice", password=PASSWORD)
    known = attempt(client, "203.0.113.1")
    unknown = attempt(client, "203.0.113.1", email="nobody@example.com")
    assert (known.status_code, known.json()) == (unknown.status_code, unknown.json())


def test_successful_logins_do_not_use_up_the_limit(client, db):
    make_user(db, "alice", password=PASSWORD)
    assert [attempt(client, "203.0.113.1", PASSWORD).status_code for _ in range(15)] == [200] * 15


def test_under_attack_the_owner_still_gets_in_and_each_attacker_gets_three(client, db):
    make_user(db, "alice", password=PASSWORD)
    for n in range(1, 7):  # 6 IPs x 10 = 60 failures, over the per-email 50
        for _ in range(10):
            attempt(client, f"198.51.100.{n}")
    codes = [attempt(client, "198.51.100.200").status_code for _ in range(5)]
    assert codes == [401, 401, 401, 429, 429]
    assert attempt(client, "198.51.100.200", PASSWORD).status_code == 429
    assert attempt(client, "198.51.100.1", PASSWORD).status_code == 429  # an earlier attacker
    assert attempt(client, "203.0.113.77", PASSWORD).status_code == 200  # the owner


def test_one_ip_trying_many_accounts_is_stopped_at_100(client, db):
    codes = [attempt(client, "203.0.113.1", email=f"u{i}@example.com").status_code for i in range(101)]
    assert codes == [401] * 100 + [429]


def test_sign_ups_are_limited_per_ip(client, db):
    def sign_up(i, ip):
        body = {"username": f"user{i}", "email": f"user{i}@example.com", "password": PASSWORD}
        return client.post("/auth/register", json=body, headers=from_ip(ip)).status_code

    assert [sign_up(i, "203.0.113.1") for i in range(21)] == [201] * 20 + [429]
    assert sign_up(99, "203.0.113.2") == 201


@pytest.mark.parametrize("header", ["x-forwarded-for", "x-real-ip", "forwarded", "cf-connecting-ip"])
def test_changing_an_untrusted_header_does_not_give_fresh_tries(client, db, header):
    codes = [
        attempt(client, "", headers={header: f"203.0.113.{i}", "x-reelmind-client-ip": f"198.51.100.{i}"}).status_code
        for i in range(11)
    ]
    assert codes == [401] * 10 + [429]


def request_with(headers, peer="192.0.2.10"):
    raw = [(k.lower().encode(), v.encode("latin-1")) for k, v in headers.items()]
    return Request({"type": "http", "headers": raw, "client": (peer, 1234) if peer else None})


@pytest.mark.parametrize(
    ("headers", "trust_cf", "expected"),
    [
        ({"x-forwarded-for": "8.8.8.8"}, False, "192.0.2.10"),
        ({"x-reelmind-client-ip": "8.8.8.8"}, False, "192.0.2.10"),
        ({"x-reelmind-proxy": "wrong" * 8, "x-reelmind-client-ip": "8.8.8.8"}, False, "192.0.2.10"),
        ({"x-reelmind-proxy": "\xff" * 40, "x-reelmind-client-ip": "8.8.8.8"}, False, "192.0.2.10"),
        ({"x-reelmind-proxy": SECRET, "x-reelmind-client-ip": "8.8.8.8, 1.1.1.1"}, False, "192.0.2.10"),
        ({"x-reelmind-proxy": SECRET, "x-reelmind-client-ip": "garbage"}, False, "192.0.2.10"),
        ({"x-reelmind-proxy": SECRET, "x-forwarded-for": "8.8.8.8"}, False, "192.0.2.10"),
        ({"cf-connecting-ip": "9.9.9.9"}, False, "192.0.2.10"),
        ({"cf-connecting-ip": "9.9.9.9"}, True, "9.9.9.9"),
        ({"cf-connecting-ip": "not an ip"}, True, "192.0.2.10"),
        (
            {"x-reelmind-proxy": SECRET, "x-reelmind-client-ip": "8.8.8.8", "cf-connecting-ip": "9.9.9.9"},
            True,
            "8.8.8.8",
        ),
    ],
)
def test_client_ip_sources(monkeypatch, headers, trust_cf, expected):
    monkeypatch.setattr(settings, "trust_cloudflare_ip", trust_cf)
    assert ratelimit.client_ip(request_with(headers)) == expected


def test_no_proxy_secret_configured_means_the_vercel_header_is_ignored(monkeypatch):
    monkeypatch.setattr(settings, "proxy_secret", None)
    headers = {"x-reelmind-proxy": "", "x-reelmind-client-ip": "8.8.8.8"}
    assert ratelimit.client_ip(request_with(headers)) == "192.0.2.10"


def test_ipv6_is_grouped_by_its_64():
    ip = ratelimit.client_ip
    same = {ip(request_with({}, peer=p)) for p in ("2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:ffff")}
    assert same == {"2001:db8:1:2::"}
    assert ip(request_with({}, peer="2001:db8:1:3::1")) == "2001:db8:1:3::"
    assert ip(request_with({}, peer="::ffff:203.0.113.5")) == "203.0.113.5"
    assert ip(request_with({}, peer=None)) == "unknown"


def test_addresses_in_one_ipv6_64_share_the_login_limit(client, db):
    codes = [attempt(client, f"2001:db8:1:2::{i:x}").status_code for i in range(1, 12)]
    assert codes == [401] * 10 + [429]


def test_signing_in_successfully_is_limited_too(client, db, monkeypatch):
    monkeypatch.setattr("app.routers.auth.SIGN_INS", ratelimit.Limit("login_ok:user", 3, 900))
    make_user(db, "alice", password=PASSWORD)
    make_user(db, "bob", password=PASSWORD)
    codes = [attempt(client, f"203.0.113.{i}", PASSWORD).status_code for i in range(5)]
    assert codes == [200, 200, 200, 429, 429]
    assert attempt(client, "203.0.113.9", PASSWORD, "bob@example.com").status_code == 200


def test_wrong_passwords_do_not_use_up_the_owners_sign_ins(client, db, monkeypatch):
    monkeypatch.setattr("app.routers.auth.SIGN_INS", ratelimit.Limit("login_ok:user", 3, 900))
    make_user(db, "alice", password=PASSWORD)
    for i in range(5):
        attempt(client, f"198.51.100.{i}")
    assert attempt(client, "203.0.113.1", PASSWORD).status_code == 200


def test_a_blocked_address_adds_no_more_rows(client, db, monkeypatch):
    monkeypatch.setattr("app.routers.auth.LOGIN_IP", ratelimit.Limit("login:ip", 3, 900))
    for i in range(3):
        attempt(client, "203.0.113.1", email=f"u{i}@example.com")
    before = db.scalar(select(func.count()).select_from(RateLimitHit))
    codes = [attempt(client, "203.0.113.1", email=f"new{i}@example.com").status_code for i in range(5)]
    assert codes == [429] * 5
    assert db.scalar(select(func.count()).select_from(RateLimitHit)) == before
