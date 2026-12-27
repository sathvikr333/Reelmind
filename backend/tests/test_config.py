"""Production settings: the rules that stop a bad deploy config early."""

import pytest
from pydantic import ValidationError

from app.config import Settings, settings

BASE = {"database_url": "postgresql+psycopg://u:p@localhost/db", "jwt_secret": "x" * 40}


def make(**overrides):
    # _env_file=None: build from these values only, not from backend/.env.
    return Settings(_env_file=None, **{**BASE, **overrides})


@pytest.mark.parametrize(
    "given",
    ["postgres://u:p@db.example.com:5432/reelmind", "postgresql://u:p@db.example.com:5432/reelmind"],
)
def test_host_style_database_urls_get_the_psycopg_driver(given):
    # Render and most hosts give "postgres://"; SQLAlchemy would then look
    # for psycopg2, which isn't installed.
    assert (
        make(database_url=given).database_url == "postgresql+psycopg://u:p@db.example.com:5432/reelmind?sslmode=require"
    )


def test_an_explicit_driver_is_left_alone():
    assert make().database_url == BASE["database_url"]


def test_cors_origins_are_a_comma_separated_list():
    s = make(cors_origins=" https://reelmind.vercel.app/ , http://localhost:5173,")
    assert s.cors_origin_list == ["https://reelmind.vercel.app", "http://localhost:5173"]


def test_wildcard_cors_is_refused():
    # "*" together with credentials would let any site use a signed-in session.
    with pytest.raises(ValidationError, match="CORS_ORIGINS"):
        make(cors_origins="*")


def test_samesite_none_requires_secure_cookies():
    with pytest.raises(ValidationError, match="COOKIE_SECURE"):
        make(cookie_samesite="none", cookie_secure=False)
    assert make(cookie_samesite="none", cookie_secure=True).cookie_samesite == "none"


def test_cookie_path_and_samesite_follow_the_settings(client, monkeypatch):
    # Behind the /api proxy the browser sees /api/auth/..., so the cookie
    # must be scoped there or it would never be sent back.
    monkeypatch.setattr(settings, "cookie_path", "/api/auth")
    monkeypatch.setattr(settings, "cookie_samesite", "strict")
    body = {"username": "proxyuser", "email": "proxy@example.com", "password": "correct horse battery"}
    cookie = client.post("/auth/register", json=body).headers["set-cookie"].lower()
    assert "path=/api/auth" in cookie and "samesite=strict" in cookie

    # Sent by hand: the test client asks for /auth/..., outside the cookie's path.
    value = cookie.split(";")[0]
    cleared = client.post("/auth/logout", headers={"Cookie": value}).headers["set-cookie"].lower()
    assert "path=/api/auth" in cleared and "max-age=0" in cleared


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ("u:p@db.example.com/x?sslmode=prefer", "u:p@db.example.com/x?sslmode=require"),
        ("u:p@db.example.com/x?sslmode=verify-full&a=b", "u:p@db.example.com/x?sslmode=verify-full&a=b"),
        ("u:p@localhost:5432/x", "u:p@localhost:5432/x"),
        ("u:p@127.0.0.1/x", "u:p@127.0.0.1/x"),
        ("u:p@postgres/x", "u:p@postgres/x"),  # another container
        ("u:p@[::1]/x", "u:p@[::1]/x"),
        ("u:p@/x?host=db.example.com", "u:p@/x?host=db.example.com&sslmode=require"),
        ("u:p@[2001:db8::1]/x", "u:p@[2001:db8::1]/x?sslmode=require"),
        ("u:p%40s@db.example.com/x", "u:p%40s@db.example.com/x?sslmode=require"),
    ],
)
def test_a_remote_database_must_use_encryption(given, expected):
    assert make(database_url=f"postgresql://{given}").database_url == f"postgresql+psycopg://{expected}"


@pytest.mark.parametrize("password", ["p", "pa#ss", "pa?ss"])
def test_switching_encryption_off_for_a_remote_database_is_refused(password):
    with pytest.raises(ValidationError, match="sslmode=disable"):
        make(database_url=f"postgresql://u:{password}@db.example.com/x?sslmode=disable")


def test_a_short_jwt_secret_is_refused():
    with pytest.raises(ValidationError, match="JWT_SECRET"):
        make(jwt_secret="x" * 31)
    assert make(jwt_secret="x" * 32)
