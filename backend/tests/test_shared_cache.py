"""The shared cache: what is kept, what never is, and a Redis that fails.

The last tests talk to a real Redis and are skipped unless
REELMIND_TEST_REDIS_URL names one (they only use their own namespace)."""

import os
import socket
import threading
import time
import uuid

import pytest
from sqlalchemy import event

from app import shared_cache
from app.config import settings
from tests.test_movies import add_movie

REDIS_URL = os.environ.get("REELMIND_TEST_REDIS_URL")


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    monkeypatch.setattr(settings, "redis_url", None)
    shared_cache.reset()
    yield
    shared_cache.reset()


@pytest.fixture
def dead_redis(monkeypatch):
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    monkeypatch.setattr(settings, "redis_url", f"redis://127.0.0.1:{port}/0")


@pytest.fixture
def silent_redis(monkeypatch):
    """Accepts connections and never answers."""
    listener = socket.create_server(("127.0.0.1", 0), backlog=50)
    monkeypatch.setattr(settings, "redis_url", f"redis://127.0.0.1:{listener.getsockname()[1]}/0")
    yield
    listener.close()


def builder(value):
    calls = []

    def build():
        calls.append(1)
        return value

    return build, calls


def backend_contract(space):
    """What both kinds of store must do."""
    assert shared_cache.get(space, "k") is None
    value = {"a": [1, 2.5, None, "ü"]}
    shared_cache.set(space, "k", value, 60)
    assert shared_cache.get(space, "k") == value
    shared_cache.get(space, "k")["a"].clear()  # a copy each time
    assert shared_cache.get(space, "k") == value
    shared_cache.delete(space, "k")
    assert shared_cache.get(space, "k") is None
    shared_cache.set(space, "k", value, 60)
    shared_cache.set(space + "-other", "k", [], 60)
    assert shared_cache.bump(space)
    assert shared_cache.get(space, "k") is None
    assert shared_cache.get(space + "-other", "k") == []


def test_in_memory():
    backend_contract("t")


def test_in_memory_entries_expire(monkeypatch):
    now = [0.0]
    monkeypatch.setattr(shared_cache._memory, "_clock", lambda: now[0])
    shared_cache.set("t", "k", 1, 10)
    now[0] = 9.9
    assert shared_cache.get("t", "k") == 1
    now[0] = 10.0
    assert shared_cache.get("t", "k") is None


def test_memory_is_bounded():
    shared_cache.set("t", "big", "x" * shared_cache.MAX_VALUE_BYTES, 60)
    assert shared_cache.get("t", "big") is None
    for i in range(shared_cache.MEMORY_ITEMS * 3):
        shared_cache.set("t", str(i), i, 60)
    assert len(shared_cache._memory) == shared_cache.MEMORY_ITEMS


def test_a_value_that_no_longer_fits_is_built_again():
    shared_cache.set("t", "k", "old shape", 60)

    def parse(value):
        if not isinstance(value, int):
            raise ValueError("not what we expect")
        return value

    assert shared_cache.cached("t", "k", 60, lambda: 7, parse) == 7
    assert shared_cache.get("t", "k") == 7


def together(count, work):
    results = [None] * count

    def run(i):
        results[i] = work()

    threads = [threading.Thread(target=run, args=(i,)) for i in range(count)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)
    return results


def test_many_misses_at_once_build_once():
    calls = []

    def build():
        calls.append(1)
        time.sleep(0.2)
        return "answer"

    assert together(8, lambda: shared_cache.cached("t", "k", 60, build)) == ["answer"] * 8
    assert len(calls) == 1 and shared_cache._flights == {}


def test_a_failed_build_is_not_shared_or_kept():
    def fail():
        raise LookupError("404")

    with pytest.raises(LookupError):
        shared_cache.cached("t", "k", 60, fail)
    assert shared_cache._flights == {} and shared_cache.get("t", "k") is None


@pytest.mark.parametrize("server", ["dead_redis", "silent_redis"])
def test_a_broken_redis_is_a_miss_and_says_so_once(request, server, caplog):
    request.getfixturevalue(server)
    shared_cache._client()  # the one-off `import redis` isn't what is being timed
    build, calls = builder({"n": 1})
    began = time.monotonic()
    for _ in range(10):
        assert shared_cache.cached("t", "k", 60, build) == {"n": 1}
    shared_cache.set("t", "k", 1, 60)
    shared_cache.delete("t", "k")
    assert shared_cache.get("t", "k") is None
    assert time.monotonic() - began < 2.5  # three timeouts of 0.3 s, then left alone
    assert len(calls) == 10 and shared_cache.breaker.is_open
    assert caplog.text.count("keeps failing") == 1
    assert shared_cache.bump("t") is False


def test_a_broken_redis_does_not_make_requests_queue(silent_redis):
    for _ in range(3):
        shared_cache.breaker.failure()
    shared_cache._client()

    def build():
        time.sleep(0.3)
        return 1

    began = time.monotonic()
    assert together(8, lambda: shared_cache.cached("t", "k", 60, build)) == [1] * 8
    assert time.monotonic() - began < 1.2  # 2.4 s if they took turns


def test_an_unusable_address_falls_back_to_memory(monkeypatch):
    monkeypatch.setattr(settings, "redis_url", "not-a-redis-address")
    backend_contract("t")


# ---------- the routes that use it ----------


@pytest.fixture
def statements(db):
    seen = []

    def note(conn, cursor, statement, *args):
        if "app.user_id" not in statement:  # only here: a real request that needs no data opens no transaction
            seen.append(statement)

    connection = db.connection()
    event.listen(connection, "before_cursor_execute", note)
    yield seen
    event.remove(connection, "before_cursor_execute", note)


@pytest.fixture
def films(db):
    drama = [add_movie(db, f"Film {i}", genres=["Drama"], popularity=10.5 + i, vote_average=None) for i in range(3)]
    drama[0].rating_count, drama[0].rating_sum = 3, 20  # rating_avg has a long fraction
    db.flush()
    return drama


@pytest.mark.parametrize("path", ["/movies", "/movies?genre=Drama&limit=2&offset=1", "/genres", "similar"])
def test_a_second_request_touches_no_database(client, films, statements, path):
    path = f"/movies/{films[0].id}/similar" if path == "similar" else path
    first = client.get(path)
    assert first.status_code == 200 and statements
    statements.clear()
    second = client.get(path)
    assert statements == []
    assert second.content == first.content
    assert second.headers["content-type"] == first.headers["content-type"]


def test_cached_films_are_byte_for_byte_the_uncached_ones(client, films):
    client.get("/movies")
    cached = client.get("/movies").content
    assert cached == client.get("/movies?q=Film").content  # searches aren't cached
    one = client.get(f"/movies/{films[0].id}").content
    assert one in cached and b'"rating_avg":6.6' in one
    client.get(f"/movies/{films[1].id}/similar")
    assert one in client.get(f"/movies/{films[1].id}/similar").content


def test_what_is_never_cached(client, db, films, statements):
    for path in ("/movies?q=film", "/movies?offset=201", f"/movies/{films[0].id}", "/movies/999999/similar"):
        client.get(path)
        db.expire_all()  # or the test's one session would answer from memory
        statements.clear()
        client.get(path)
        assert statements, path


def test_different_requests_do_not_share_an_answer(client, db, films):
    add_movie(db, "Other", genres=["Horror"], popularity=1, release_year=1999)
    titles = lambda query: [m["title"] for m in client.get(f"/movies{query}").json()["items"]]  # noqa: E731
    assert len(titles("")) == 4
    assert titles("?genre=Horror") == ["Other"] == titles("?genre=horror")
    assert titles("?year_to=1999") == ["Other"]
    assert titles("?limit=1") == ["Film 2"]
    assert titles("?limit=1&offset=1") == ["Film 1"]
    assert titles("?sort=upcoming") == []
    assert [m["title"] for m in client.get(f"/movies/{films[0].id}/similar?limit=1").json()] == ["Film 2"]
    assert len(client.get(f"/movies/{films[0].id}/similar").json()) == 2


def test_a_script_can_throw_the_film_lists_away(client, db, films):
    assert client.get("/movies").json()["total"] == 3
    add_movie(db, "New")
    assert client.get("/movies").json()["total"] == 3  # up to five minutes old
    assert shared_cache.invalidate_movies()
    assert client.get("/movies").json()["total"] == 4


def test_the_site_works_without_its_redis(client, films, dead_redis):
    for _ in range(3):
        assert client.get("/movies").json()["total"] == 3
        assert "Drama" in client.get("/genres").json()


# ---------- a real Redis ----------


@pytest.fixture
def real_redis(monkeypatch):
    if not REDIS_URL:
        pytest.skip("REELMIND_TEST_REDIS_URL isn't set")
    monkeypatch.setattr(settings, "redis_url", REDIS_URL)


def test_on_a_real_redis(real_redis):
    space = f"test-{uuid.uuid4().hex}"
    backend_contract(space)
    assert not shared_cache.breaker.is_open and len(shared_cache._memory) == 0
    shared_cache.set(space, "short", 1, 0.2)
    assert shared_cache.get(space, "short") == 1
    time.sleep(0.4)
    assert shared_cache.get(space, "short") is None


def test_on_a_real_redis_junk_is_a_miss(real_redis):
    space = f"test-{uuid.uuid4().hex}"
    shared_cache.set(space, "k", 1, 60)
    client = shared_cache._client()
    client.set(shared_cache._full_key(space, "k"), b"\x80\x04not json", ex=60)
    assert shared_cache.get(space, "k") is None


def test_the_routes_on_a_real_redis(real_redis, client, films, statements):
    shared_cache.invalidate_movies()
    first = client.get("/movies").content
    statements.clear()
    assert client.get("/movies").content == first and statements == []
    assert len(shared_cache._memory) == 0
    shared_cache.invalidate_movies()


def test_what_the_websites_cdn_may_keep(client, films):
    def rule(path, **headers):
        return client.get(path, headers=headers).headers["Cache-Control"]

    film = films[0].id
    for path in ("/movies", "/genres", f"/movies/{film}/similar"):
        assert "s-maxage=60" in rule(path) and "max-age=0" in rule(path)
        # An expired token is refused elsewhere; here it only means: not shared.
        assert rule(path, Authorization="Bearer x") == "no-store"
    for path in ("/movies?q=heat", f"/movies/{film}", "/health", "/features", "/movies/999999", "/movies?limit=0"):
        assert rule(path) == "no-store", path
