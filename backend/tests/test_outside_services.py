"""The code that only runs in production: the picture bucket and real email.

Both talk to a stand-in here, so this proves WHAT we send, not that the real
service accepts it. That still needs a try after the first deploy."""

import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx
import pytest

from app import mailer, storage
from app.config import settings

NAME = "a" * 32 + ".webp"


@pytest.fixture(autouse=True)
def fresh_mail_breaker():
    mailer.breaker.reset()
    yield
    mailer.breaker.reset()


@pytest.fixture
def bucket(monkeypatch):
    """A tiny S3 server: files in a dict, and the requests it received."""
    files: dict[str, bytes] = {}
    requests: list[tuple[str, str, dict]] = []

    class Handler(BaseHTTPRequestHandler):
        def answer(self, status: int, body: bytes = b"") -> None:
            requests.append((self.command, self.path, {k.lower(): v for k, v in self.headers.items()}))
            self.send_response(status)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_PUT(self) -> None:
            files[self.path] = self.rfile.read(int(self.headers["Content-Length"]))
            self.answer(200)

        def do_GET(self) -> None:
            if self.path in files:
                self.answer(200, files[self.path])
            else:
                self.answer(404, b"<Error><Code>NoSuchKey</Code><Message>No such key</Message></Error>")

        def do_DELETE(self) -> None:
            files.pop(self.path, None)
            self.answer(204)

        def log_message(self, *args) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
    monkeypatch.setattr(settings, "s3_bucket", "pictures")
    monkeypatch.setattr(settings, "aws_endpoint_url_s3", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setattr(settings, "aws_region", "ap-southeast-1")
    monkeypatch.setattr(settings, "aws_access_key_id", "test-key")
    monkeypatch.setattr(settings, "aws_secret_access_key", "test-secret")
    yield files, requests
    server.shutdown()
    server.server_close()


def test_a_picture_can_be_stored_read_and_deleted(bucket):
    files, requests = bucket
    store = storage.S3Storage()
    store.put(NAME, b"picture", "image/webp")
    assert files == {f"/pictures/avatars/{NAME}": b"picture"}  # bucket in the path, exact bytes
    assert store.get(NAME) == b"picture"
    store.delete(NAME)
    assert store.get(NAME) is None

    _, _, headers = requests[0]
    assert headers["content-type"] == "image/webp"
    assert headers["authorization"].startswith("AWS4-HMAC-SHA256")
    assert "test-secret" not in str(requests)


def test_brevo_gets_the_email_and_the_key_in_a_header(monkeypatch):
    sent = {}

    def post(url, **kwargs):
        sent.update(kwargs, url=url)
        return httpx.Response(201, request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx, "post", post)
    monkeypatch.setattr(settings, "email_backend", "brevo")
    monkeypatch.setattr(settings, "email_from", "hello@example.com")
    monkeypatch.setattr(settings, "brevo_api_key", "brevo-key")
    mailer.send("ada@example.com", "Hi", "Text")
    assert sent["url"] == "https://api.brevo.com/v3/smtp/email"
    assert sent["headers"]["api-key"] == "brevo-key"
    assert sent["json"]["to"] == [{"email": "ada@example.com"}]
    assert sent["json"]["sender"]["email"] == "hello@example.com"
    assert (sent["json"]["subject"], sent["json"]["textContent"]) == ("Hi", "Text")


def test_a_refused_email_is_logged_without_the_address(monkeypatch, caplog):
    monkeypatch.setattr(
        httpx, "post", lambda url, **_: httpx.Response(401, request=httpx.Request("POST", url), text="bad key")
    )
    monkeypatch.setattr(settings, "email_backend", "brevo")
    with caplog.at_level("ERROR", logger="reelmind.mail"), pytest.raises(mailer.MailError):
        mailer.send("ada@example.com", "Hi", "https://example.com/reset#token")
    assert "email could not be sent" in caplog.text
    assert "ada@example.com" not in caplog.text and "token" not in caplog.text
