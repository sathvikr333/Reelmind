"""/ping (keep-alive, no database) and /health (database check)."""

from sqlalchemy.exc import OperationalError

from app import shared_cache
from app.config import settings
from app.database import get_db
from app.main import app


def test_health_checks_the_database(client):
    assert client.get("/health").json() == {"status": "ok", "database": "connected", "cache": "in memory"}


def test_not_ready_without_the_database_but_ready_without_the_cache(client, monkeypatch):
    monkeypatch.setattr(settings, "redis_url", "redis://127.0.0.1:1/0")
    answer = client.get("/health")
    assert answer.status_code == 200 and answer.json()["cache"] == "down"

    def no_database():
        raise OperationalError("SELECT 1", {}, Exception("at db.internal"))
        yield

    original = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = no_database
    try:
        answer = client.get("/health")
    finally:
        app.dependency_overrides[get_db] = original
        shared_cache.reset()
    assert answer.status_code == 503 and "db.internal" not in answer.text


def test_ping_never_touches_the_database(client):
    # If /ping asked for a database session, this override would blow up.
    def no_database():
        raise AssertionError("/ping must not open a database session")
        yield  # pragma: no cover - makes this a generator like get_db

    original = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = no_database
    try:
        response = client.get("/ping")
    finally:
        app.dependency_overrides[get_db] = original
    assert response.status_code == 200 and response.json() == {"status": "ok"}


def test_ping_answers_head_requests(client):
    # UptimeRobot checks with HEAD by default; a 405 here shows the API as down.
    response = client.head("/ping")
    assert response.status_code == 200
    assert response.content == b""
