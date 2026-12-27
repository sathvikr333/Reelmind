"""One error shape, no secrets in answers or logs, and no 500 for bad input."""

import json
import logging
import sys

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.database import get_db
from app.main import app
from app.observability import _Formatter, redact
from tests.helpers_tdd import PASSWORD, auth, cheap_hashing, make_user  # noqa: F401
from tests.test_movies import add_movie

SECRET = "hunter2-super-secret-password"  # noqa: S105


def assert_shape(response, status):
    assert response.status_code == status, response.text
    assert isinstance(response.json()["detail"], str) and response.json()["detail"]
    assert len(response.headers["x-request-id"]) == 32


def test_every_kind_of_error_has_a_string_detail_and_a_request_id(client):
    assert_shape(client.get("/nothing-here"), 404)
    assert_shape(client.delete("/ping"), 405)
    assert_shape(client.get("/users/me"), 401)
    assert_shape(client.get("/movies/999999"), 404)
    assert_shape(client.get("/movies?limit=0"), 422)
    assert_shape(client.get("/movies/abc"), 422)
    assert_shape(client.post("/auth/login", content=b"{nope", headers={"content-type": "application/json"}), 422)


def test_the_request_id_is_ours_not_the_callers(client):
    first = client.get("/ping", headers={"X-Request-ID": "forged"})
    assert first.headers["x-request-id"] != "forged"
    assert first.headers["x-request-id"] != client.get("/ping").headers["x-request-id"]


@pytest.mark.parametrize(
    ("url", "body"),
    [
        ("/auth/register", {"username": "a!", "email": "bad", "password": SECRET}),
        ("/auth/register", {"username": "alice", "email": "a@b.co", "password": SECRET * 10}),
        ("/auth/register", {"password": SECRET}),
        ("/auth/login", {"email": "not-an-email", "password": SECRET}),
        ("/auth/login", {"email": "a@b.co", "password": [SECRET]}),
        ("/auth/password-reset/confirm", {"token": "short", "new_password": SECRET}),
    ],
)
def test_a_422_never_echoes_the_password(client, url, body):
    response = client.post(url, json=body)
    assert_shape(response, 422)
    assert SECRET not in response.text
    assert response.json()["errors"] and response.json()["request_id"] == response.headers["x-request-id"]


def broken(error):
    def dependency():
        raise error

    app.dependency_overrides[get_db] = dependency
    return TestClient(app, raise_server_exceptions=False)


def test_an_unhandled_error_is_a_clean_500(client):
    response = broken(RuntimeError("secret internal path C:/srv/app")).get(
        "/health", headers={"Origin": "http://localhost:5173"}
    )
    assert_shape(response, 500)
    assert response.json() == {
        "detail": "Something went wrong on our side.",
        "request_id": response.headers["x-request-id"],
    }


def test_a_database_outage_is_503_without_internals(client):
    error = OperationalError("SELECT secret FROM x", {}, Exception("password=abc host=db.internal"))
    response = broken(error).get("/health")
    assert_shape(response, 503)
    assert response.headers["retry-after"] == "5"
    assert "internal" not in response.text and "SELECT" not in response.text


# ---------- body limit ----------


def test_a_declared_large_body_is_413(client):
    response = client.post("/auth/login", content=b"x" * 70_000, headers={"content-type": "application/json"})
    assert_shape(response, 413)
    assert response.json()["code"] == "too_large"


def test_a_chunked_large_body_is_413_too(client):
    """No Content-Length: the bytes must be counted as they arrive."""
    chunks = (b"x" * 10_000 for _ in range(10))
    response = client.post("/auth/login", content=chunks, headers={"content-type": "application/json"})
    assert_shape(response, 413)


def test_the_larger_picture_limit_applies_only_to_the_upload_path(client, db):
    user = make_user(db, "alice")
    response = client.patch("/users/me", content=b" " * 70_000, headers=auth(user))
    assert response.status_code == 413


# ---------- hostile values ----------

NUL = "a\x00b"
HUGE = 10**30


@pytest.mark.parametrize(
    ("method", "url", "body"),
    [
        ("GET", f"/movies/{HUGE}", None),
        ("GET", "/movies/2147483648", None),
        ("GET", f"/movies/{HUGE}/reviews", None),
        ("GET", f"/movies/{HUGE}/similar", None),
        ("PUT", f"/me/watchlist/{HUGE}", None),
        ("PUT", f"/movies/{HUGE}/rating", {"rating": 5}),
        ("GET", f"/groups/{HUGE}", None),
        ("PATCH", f"/reviews/{HUGE}", {"body": "x"}),
        ("DELETE", f"/me/diary/{HUGE}", None),
        ("POST", "/me/diary", {"movie_id": HUGE, "watched_on": "2026-01-01"}),
        ("POST", "/groups", {"name": "g", "cover_movie_id": HUGE}),
        ("POST", f"/me/notifications/read?up_to={HUGE}", None),
        ("DELETE", f"/me/group-invitations/{HUGE}", None),
        ("GET", "/movies?q=a%00b", None),
        ("GET", "/movies?genre=a%00b", None),
        ("GET", "/users/a%00b", None),
        ("GET", "/users?q=a%00b", None),
        ("PATCH", "/users/me", {"display_name": NUL}),
        ("POST", "/groups", {"name": NUL}),
        ("POST", "/movies/{film}/reviews", {"body": NUL}),
        ("PATCH", "/me/settings/preferences", {"favourite_genres": [NUL]}),
        ("PATCH", "/users/me", '{"bio": "\\ud800"}'),
        ("POST", "/movies/{film}/reviews", '{"body": "x\\ud800"}'),
        ("POST", "/auth/register", '{"username":"zed","email":"z@ex.com","password":"abcdefgh\\ud800"}'),
        ("POST", "/auth/login", '{"email":"z@ex.com","password":"abcdefgh\\ud800"}'),
        ("GET", "/movies/{film}/reviews?cursor=MjAyNi0wMS0wMXw5OTk5OTk5OTk5OTk=", None),
    ],
)
def test_hostile_values_are_never_a_500(client, db, method, url, body):
    user = make_user(db, "alice")
    url = url.replace("{film}", str(add_movie(db).id))
    kwargs = {"content": body} if isinstance(body, str) else {"json": body}
    headers = {**auth(user), "content-type": "application/json"}
    response = TestClient(app, raise_server_exceptions=False).request(method, url, headers=headers, **kwargs)
    assert response.status_code < 500, response.text


# ---------- redaction ----------

JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcDEF_123-xyz"
LEAKS = [
    (f"token {JWT} end", JWT),
    ("Authorization: Bearer abc.def-ghi_jkl==", "abc.def-ghi_jkl"),
    ("BEARER sometoken123", "sometoken123"),
    ("postgresql+psycopg://postgres:S3cr3t!pw@localhost:5432/db", "S3cr3t!pw"),
    ("mail to jane.doe+x@mail.example.co.uk failed", "jane.doe+x@mail.example.co.uk"),
]


@pytest.mark.parametrize(("line", "secret"), LEAKS)
def test_redact(line, secret):
    assert secret not in redact(line)


@pytest.mark.parametrize("as_json", [False, True])
def test_the_formatter_redacts_messages_fields_and_tracebacks(as_json):
    try:
        raise ValueError(f"bad token {JWT} for bob@example.com")
    except ValueError:
        exc_info = sys.exc_info()
    record = logging.LogRecord("reelmind.x", logging.ERROR, "f", 1, "user bob@example.com %s", (JWT,), exc_info)
    record.fields = {"url": "postgres://u:topsecret@h/db"}
    line = _Formatter(as_json).format(record)
    assert JWT not in line and "bob@example.com" not in line and "topsecret" not in line
    if as_json:
        assert json.loads(line)["level"] == "error"


def test_the_access_log_has_the_route_template_and_no_query_or_token(client, db, monkeypatch):
    records = []

    class Keep(logging.Handler):
        def emit(self, record):
            records.append(self.format(record))

    handler = Keep()
    handler.setFormatter(_Formatter(True))
    logger = logging.getLogger("reelmind.access")
    # Alembic's logging setup (run by conftest) disables existing loggers.
    monkeypatch.setattr(logger, "disabled", False)
    logger.addHandler(handler)
    try:
        client.get("/users/somebody?secret=in-the-query", headers={"Authorization": f"Bearer {JWT}"})
        client.post("/auth/login", json={"email": "who@example.com", "password": PASSWORD})
        client.get("/ping")
    finally:
        logger.removeHandler(handler)
    text = "\n".join(records)
    assert [json.loads(r)["route"] for r in records] == ["/users/{username}", "/auth/login"]
    for secret in ("somebody", "in-the-query", JWT, "who@example.com", PASSWORD):
        assert secret not in text
