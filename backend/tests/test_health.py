"""/ping (keep-alive, no database) and /health (database check)."""

from app.database import get_db
from app.main import app


def test_health_checks_the_database(client):
    assert client.get("/health").json() == {"status": "ok", "database": "connected"}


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
