"""Outside services that fail or crawl: the breaker, the picture bucket, email
and the deadline on slow answers. No database is needed."""

import gzip
import json
import socket
import threading
import time
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from app import catalog_fill, mailer, storage
from app import wikidata as wikidata_module
from app.breaker import Breaker
from app.config import settings
from app.main import app
from app.tmdb import TMDBClient

NAME = "a" * 32 + ".webp"
OTHER = "b" * 32 + ".webp"


@pytest.fixture(autouse=True)
def fresh_breakers():
    mailer.breaker.reset()
    yield
    mailer.breaker.reset()


# ---------- the breaker ----------


def test_catalog_fill_still_offers_the_breaker():
    assert catalog_fill.Breaker is Breaker


def tripped(now):
    breaker = Breaker(threshold=3, cooldown=60, clock=lambda: now[0])
    for _ in range(3):
        assert breaker.allow()
        breaker.failure()
    assert breaker.is_open and not breaker.allow()
    now[0] = 60.0
    return breaker


def test_after_the_cooldown_only_one_trial_goes_through():
    now = [0.0]
    breaker = tripped(now)
    assert not breaker.is_open  # reading doesn't use up the trial
    assert not breaker.is_open
    assert breaker.allow()
    assert breaker.is_open and not breaker.allow()  # everyone else waits for it
    breaker.success()
    assert not breaker.is_open and breaker.allow() and breaker.allow()


def test_a_failed_trial_opens_it_again_at_once():
    now = [0.0]
    breaker = tripped(now)
    assert breaker.allow()
    assert breaker.failure()  # one is enough, and it says it opened
    assert breaker.is_open
    now[0] = 119.0
    assert not breaker.allow()
    now[0] = 120.0
    assert breaker.allow()


def test_a_trial_that_never_reports_does_not_block_for_ever():
    now = [0.0]
    breaker = tripped(now)
    assert breaker.allow() and not breaker.allow()
    now[0] = 120.0
    assert breaker.allow()


# ---------- the picture bucket ----------


class NoSuchKey(Exception):
    pass


class FakeS3:
    exceptions = SimpleNamespace(NoSuchKey=NoSuchKey)

    def __init__(self):
        self.files: dict[str, bytes] = {}
        self.gets = 0
        self.down = False
        self.hold: threading.Event | None = None
        self.on_get = None

    def _check(self):
        if self.down:
            raise ConnectionError("bucket unreachable")

    def put_object(self, *, Bucket, Key, Body, ContentType):
        self._check()
        self.files[Key] = Body

    def get_object(self, *, Bucket, Key):
        self.gets += 1
        self._check()
        if self.hold is not None:
            self.hold.wait(5)
        if Key not in self.files:
            raise NoSuchKey
        data = self.files[Key]
        if self.on_get:
            self.on_get()
        return {"Body": SimpleNamespace(read=lambda: data)}

    def delete_object(self, *, Bucket, Key):
        self._check()
        self.files.pop(Key, None)


@pytest.fixture
def bucket(monkeypatch):
    monkeypatch.setattr(settings, "s3_bucket", "pictures")
    monkeypatch.setattr(settings, "aws_region", "ap-southeast-1")
    store = storage.S3Storage()
    store._s3 = FakeS3()
    return store, store._s3


def test_the_bucket_client_gives_up_quickly(monkeypatch):
    monkeypatch.setattr(settings, "aws_region", "ap-southeast-1")
    config = storage.S3Storage()._s3.meta.config
    assert (config.connect_timeout, config.read_timeout) == (3, 5)
    assert config.retries["total_max_attempts"] == 2


def test_a_picture_is_read_from_the_bucket_once(bucket):
    store, s3 = bucket
    s3.files[f"avatars/{NAME}"] = b"picture"
    assert [store.get(NAME) for _ in range(3)] == [b"picture"] * 3
    assert s3.gets == 1


def test_not_found_is_remembered_for_a_moment(bucket):
    store, s3 = bucket
    assert store.get(NAME) is None and store.get(NAME) is None
    assert s3.gets == 1


def test_put_and_delete_keep_the_cache_right(bucket):
    store, s3 = bucket
    assert store.get(NAME) is None
    store.put(NAME, b"picture", "image/webp")
    assert store.get(NAME) == b"picture"
    store.delete(NAME)
    assert store.get(NAME) is None


def test_a_delete_during_a_read_is_not_undone(bucket):
    store, s3 = bucket
    s3.files[f"avatars/{NAME}"] = b"picture"
    s3.on_get = lambda: store.delete(NAME)
    assert store.get(NAME) == b"picture"
    s3.on_get = None
    assert store.get(NAME) is None


def test_the_picture_cache_is_bounded(bucket, monkeypatch):
    store, s3 = bucket
    s3.files[f"avatars/{NAME}"] = b"x" * (storage.MAX_CACHED_PICTURE + 1)
    store.get(NAME)
    store.get(NAME)
    assert s3.gets == 2  # too big to keep

    cache = storage.PictureCache(max_items=3, max_bytes=100)
    for i in range(10):
        cache.put(str(i), b"x" * 40)
    assert len(cache) == 2 and cache.size == 80
    for i in range(10):
        cache.put(f"small{i}", b"x")
    assert len(cache) == 3
    cache.drop("small9")
    assert len(cache) == 2 and cache.size == 2


def test_a_cached_picture_is_not_kept_for_ever():
    now = [0.0]
    cache = storage.PictureCache(clock=lambda: now[0])
    cache.put(NAME, b"picture")
    now[0] = storage.KEEP_SECONDS - 1
    assert cache.get(NAME) == b"picture"
    now[0] = storage.KEEP_SECONDS
    assert cache.get(NAME) is None and cache.size == 0


def test_an_outage_stops_being_asked_but_cached_pictures_still_show(bucket):
    store, s3 = bucket
    store.put(NAME, b"picture", "image/webp")
    s3.down = True
    for _ in range(6):
        with pytest.raises(storage.StorageDown):
            store.get(OTHER)
    assert s3.gets == 3
    assert store.get(NAME) == b"picture"
    with pytest.raises(storage.StorageDown):
        store.put(OTHER, b"x", "image/webp")


def test_delete_is_still_tried_while_the_breaker_is_open(bucket):
    store, s3 = bucket
    store.put(NAME, b"picture", "image/webp")
    for _ in range(3):
        store._breaker.failure()
    store.delete(NAME)  # otherwise the picture would stay in the bucket
    assert s3.files == {}


def test_only_a_few_reads_at_once(bucket, monkeypatch):
    monkeypatch.setattr(storage, "READ_WAIT_SECONDS", 0.05)
    store, s3 = bucket
    s3.hold = threading.Event()
    names = [c * 32 + ".webp" for c in "cdef"]
    threads = [threading.Thread(target=store.get, args=(n,)) for n in names]
    for t in threads:
        t.start()
    while s3.gets < storage.READS_AT_ONCE:
        time.sleep(0.01)
    with pytest.raises(storage.StorageBusy):
        store.get(NAME)
    assert s3.gets == storage.READS_AT_ONCE
    s3.hold.set()
    for t in threads:
        t.join()
    assert store.get(NAME) is None  # places are given back


@pytest.mark.parametrize(("error", "code"), [(storage.StorageDown, "storage_down"), (storage.StorageBusy, "busy")])
def test_the_picture_url_answers_503_not_500(error, code):
    class Broken:
        def get(self, name):
            raise error

    app.dependency_overrides[storage.get_storage] = lambda: Broken()
    try:
        response = TestClient(app, raise_server_exceptions=False).get(f"/media/avatars/{NAME}")
    finally:
        app.dependency_overrides.clear()
    assert (response.status_code, response.json()["code"]) == (503, code)
    assert int(response.headers["Retry-After"]) > 0


def test_an_unreachable_bucket_is_storage_down(monkeypatch):
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    monkeypatch.setattr(settings, "s3_bucket", "pictures")
    monkeypatch.setattr(settings, "aws_endpoint_url_s3", f"http://127.0.0.1:{port}")
    monkeypatch.setattr(settings, "aws_region", "ap-southeast-1")
    monkeypatch.setattr(settings, "aws_access_key_id", "k")
    monkeypatch.setattr(settings, "aws_secret_access_key", "s")
    with pytest.raises(storage.StorageDown):
        storage.S3Storage().get(NAME)


# ---------- email ----------


def brevo(monkeypatch, answer):
    calls = []

    def post(url, **kwargs):
        calls.append(url)
        if isinstance(answer, Exception):
            raise answer
        return httpx.Response(answer, request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx, "post", post)
    monkeypatch.setattr(settings, "email_backend", "brevo")
    return calls


@pytest.mark.parametrize(
    ("answer", "retryable"), [(500, True), (429, True), (401, True), (400, False), (httpx.ConnectError("x"), True)]
)
def test_a_failed_email_is_a_mail_error(monkeypatch, caplog, answer, retryable):
    brevo(monkeypatch, answer)
    with pytest.raises(mailer.MailError) as failure:
        mailer.send("ada@example.com", "Hi", "https://example.com/reset#token")
    assert failure.value.retryable is retryable
    said = caplog.text + str(failure.value)
    assert "ada@example.com" not in said and "token" not in said
    assert failure.value.__cause__ is None and failure.value.__suppress_context__


def test_a_broken_provider_is_left_alone(monkeypatch):
    calls = brevo(monkeypatch, 503)
    for _ in range(6):
        with pytest.raises(mailer.MailError):
            mailer.send("ada@example.com", "Hi", "Text")
    assert len(calls) == 3


def test_one_bad_address_does_not_stop_the_others(monkeypatch):
    calls = brevo(monkeypatch, 400)
    for _ in range(6):
        with pytest.raises(mailer.MailError):
            mailer.send("ada@example.com", "Hi", "Text")
    assert len(calls) == 6


# ---------- answers that trickle ----------


@pytest.fixture
def trickle():
    """A real server that sends a long answer one byte at a time."""
    listener = socket.create_server(("127.0.0.1", 0))
    stop = threading.Event()

    def serve():
        try:
            conn, _ = listener.accept()
        except OSError:
            return
        with conn:
            conn.recv(65536)
            conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 10000\r\n\r\n")
            for _ in range(60):  # gives up after 3 s, so a failing test ends
                if stop.wait(0.05):
                    return
                try:
                    conn.sendall(b" ")
                except OSError:
                    return

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{listener.getsockname()[1]}"
    stop.set()
    listener.close()
    thread.join(5)


def test_wikidata_stops_a_trickled_answer_at_the_deadline(trickle, monkeypatch):
    monkeypatch.setattr(wikidata_module, "WIKIDATA_API", trickle)
    client = wikidata_module.WikidataClient("test", timeout=0.4)
    began = time.monotonic()
    with pytest.raises(httpx.ReadTimeout):
        client.search(1)
    assert time.monotonic() - began < 1.5


def test_tmdb_stops_a_trickled_answer_at_the_deadline(trickle):
    with TMDBClient("x", retries=1, timeout=0.3) as client:
        client._http.base_url = trickle
        began = time.monotonic()
        with pytest.raises(httpx.ReadTimeout):
            client.get_json("/movie/1")
        assert time.monotonic() - began < 1.5


def tmdb_answering(**response):
    client = TMDBClient("x", retries=1)
    client._http = httpx.Client(
        base_url="https://tmdb.test",
        transport=httpx.MockTransport(lambda request: httpx.Response(200, **response)),
    )
    return client


def pieces(data):
    yield from (data[i : i + 7] for i in range(0, len(data), 7))


def test_tmdb_reads_a_compressed_streamed_answer():
    body = gzip.compress(json.dumps({"ok": 1}).encode())
    client = tmdb_answering(content=pieces(body), headers={"Content-Encoding": "gzip"})
    assert client.get_json("/x") == {"ok": 1}


@pytest.mark.parametrize(
    "response",
    [
        {"content": b" " * 2000},
        {"content": pieces(b" " * 2000)},
        {"content": pieces(gzip.compress(b" " * 2000)), "headers": {"Content-Encoding": "gzip"}},
        {"content": pieces(b"not gzip"), "headers": {"Content-Encoding": "gzip"}},
        {"content": pieces(gzip.compress(b"{}")[:-6]), "headers": {"Content-Encoding": "gzip"}},
        {"content": b"<html>"},
    ],
    ids=["big", "big streamed", "big once unpacked", "bad gzip", "cut off", "not json"],
)
def test_every_bad_tmdb_answer_is_an_http_error(monkeypatch, response):
    monkeypatch.setattr("app.tmdb.MAX_BYTES", 1000)
    with pytest.raises(httpx.HTTPError):
        tmdb_answering(**response).get_json("/x")
