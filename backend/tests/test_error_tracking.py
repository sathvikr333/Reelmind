"""Errors really arrive, and carry nothing private. A small server stands in for Sentry."""

import gzip
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
from sqlalchemy.exc import IntegrityError

from app import error_tracking
from app.config import settings
from app.database import get_db
from app.main import app

# Built from pieces: the report includes the source line, and the test must not
# find the value there.
EMAIL, SECRET = "@".join(["alice", "example.com"]), "".join(["hun", "ter2"])
STACK = """TypeError: x is undefined
    at draw (https://site.example/assets/index-abc.js?t=secret:1:2345)
    at https://site.example/assets/index-abc.js:9:1"""


@pytest.fixture
def sentry(monkeypatch):
    import sentry_sdk

    received = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            if self.headers.get("Content-Encoding") == "gzip":
                body = gzip.decompress(body)
            received.append(body.decode())
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, *_):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(settings, "sentry_dsn", f"http://key@127.0.0.1:{server.server_port}/1")
    monkeypatch.setattr(settings, "environment", "staging")
    monkeypatch.setattr(error_tracking, "_on", False)
    error_tracking.setup()

    def events():
        sentry_sdk.flush(5)
        lines = [json.loads(line) for text in received for line in text.splitlines() if line.startswith("{")]
        return [line for line in lines if "exception" in line]

    yield events
    sentry_sdk.get_client().close(timeout=1)
    sentry_sdk.init()
    server.shutdown()


def test_a_crash_arrives_without_private_data(client, sentry):
    def broken():
        secret_local = SECRET
        raise RuntimeError(f"no such person: {EMAIL} {len(secret_local)}")
        yield

    original = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = broken
    try:
        answer = client.get("/movies?q=private-words", headers={"Authorization": "Bearer abcdef", "Cookie": "a=b"})
    finally:
        app.dependency_overrides[get_db] = original
    assert answer.status_code == 500
    (event,) = sentry()
    assert event["tags"]["request_id"] == answer.json()["request_id"] and event["environment"] == "staging"
    assert event["exception"]["values"][-1]["stacktrace"]["frames"]
    sent = json.dumps(event)
    for private in (EMAIL, SECRET, "private-words", "abcdef", "Cookie"):
        assert private not in sent


def test_what_the_database_says_is_not_passed_on(sentry):
    try:
        raise IntegrityError("INSERT", {}, Exception(f"Key (email)=({SECRET}) already exists"))
    except IntegrityError as error:
        error_tracking.report(error)
    (event,) = sentry()
    assert SECRET not in json.dumps(event)


def test_an_error_in_the_browser_arrives(client, sentry):
    body = {
        "kind": "TypeError",
        "message": "x is undefined\nfor bob@example.com",
        "stack": STACK,
        "page": "/u/:username",
    }
    assert client.post("/client-errors", json=body).status_code == 204
    (event,) = sentry()
    error = event["exception"]["values"][0]
    assert error["type"] == "TypeError" and event["tags"]["page"] == "/u/:username"
    assert [f["function"] for f in error["stacktrace"]["frames"]] == ["?", "draw"]
    assert "secret" not in json.dumps(event) and "bob@" not in json.dumps(event)


def test_browser_errors_are_limited_and_checked(client, monkeypatch):
    sent = []
    monkeypatch.setattr(error_tracking, "report_browser", lambda *a, **k: sent.append(a))
    for _ in range(22):
        assert client.post("/client-errors", json={"message": "a"}).status_code == 204
    assert len(sent) == 20
    assert client.post("/client-errors", json={"page": "/u/x?token=1"}).status_code == 422


def test_without_an_address_nothing_is_sent(monkeypatch):
    monkeypatch.setattr(error_tracking, "_on", False)
    error_tracking.report(ValueError("x"))
    monkeypatch.setattr(settings, "sentry_dsn", "not an address")
    error_tracking.setup()  # logged, not raised
    assert not error_tracking._on
