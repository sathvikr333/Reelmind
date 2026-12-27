"""The TMDB client (with a mock transport) and how the API copes with it."""

import json
import threading

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import sessionmaker

from app import catalog_fill, ratelimit
from app import tmdb as tmdb_module
from app.cache import TTLCache
from app.database import get_db
from app.main import app
from app.models import Genre, Movie
from app.tmdb import TMDB_API, TMDBClient, get_tmdb
from tests.conftest import FakeTMDB
from tests.test_movies import add_movie


@pytest.fixture
def sleeps(monkeypatch):
    waited = []
    monkeypatch.setattr(tmdb_module.time, "sleep", waited.append)
    return waited


@pytest.fixture(autouse=True)
def fresh_catalog():
    catalog_fill.reset()
    yield
    catalog_fill.reset()


def make_client(*responses, **options):
    """Each response is used once; the last one repeats. Exceptions are raised."""
    queue, seen = list(responses), []

    def handler(request):
        seen.append(request)
        item = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(item, Exception):
            raise item
        return httpx.Response(item.status_code, content=item.content, headers=item.headers)

    client = TMDBClient("secret-token", **options)
    client._http = httpx.Client(base_url=TMDB_API, headers=client._http.headers, transport=httpx.MockTransport(handler))
    return client, seen


OK = httpx.Response(200, json={"results": [], "genres": []})


def busy(value=None):
    return httpx.Response(429, headers={"Retry-After": value} if value is not None else {})


def test_the_token_is_a_header_never_part_of_the_url(sleeps):
    client, seen = make_client(OK)
    client.search("Dune")
    assert seen[0].headers["authorization"] == "Bearer secret-token"
    assert "secret-token" not in str(seen[0].url)


@pytest.mark.parametrize("failure", [httpx.ConnectError("reset"), httpx.Response(503), busy("1")])
def test_temporary_failures_are_retried(sleeps, failure):
    client, seen = make_client(failure, OK, retries=2)
    assert client.search("x") == []
    assert len(seen) == 2 and len(sleeps) == 1


@pytest.mark.parametrize("status", [400, 401, 404])
def test_permanent_errors_are_not_retried(sleeps, status):
    client, seen = make_client(httpx.Response(status), retries=5)
    with pytest.raises(httpx.HTTPStatusError):
        client.details(1)
    assert len(seen) == 1 and sleeps == []


def test_it_gives_up_after_the_last_try(sleeps):
    client, seen = make_client(httpx.ConnectTimeout("slow"), retries=3)
    with pytest.raises(httpx.TransportError):
        client.search("x")
    assert len(seen) == 3 and sleeps == [1, 2]


def test_a_very_long_retry_after_raises_instead_of_sleeping(sleeps):
    client, seen = make_client(busy("600"), retries=5, max_wait=60)
    with pytest.raises(httpx.HTTPStatusError):
        client.search("x")
    assert sleeps == [] and len(seen) == 1


def test_backoff_never_exceeds_max_wait(sleeps):
    client, _ = make_client(httpx.ConnectError("x"), retries=5, max_wait=1)
    with pytest.raises(httpx.TransportError):
        client.search("x")
    assert sleeps == [1]


@pytest.mark.parametrize("value", ["nan", "inf", "-5", "Wed, 21 Oct 2026 07:28:00 GMT", "soon", "", None])
def test_an_unusable_retry_after_means_the_default_wait(sleeps, value):
    client, _ = make_client(busy(value), OK, retries=2)
    client.search("x")
    assert sleeps == [2]


@pytest.mark.parametrize("body", [b"<html>error</html>", b"", b'{"results": [', b"{}"])
def test_malformed_answers_give_local_results(client, db, tmdb_override, body):
    add_movie(db, "Dune")
    real_client, _ = make_client(httpx.Response(200, content=body))
    tmdb_override(real_client)
    response = client.get("/movies?q=dune")
    assert [m["title"] for m in response.json()["items"]] == ["Dune"]


@pytest.mark.parametrize("body", [[], None, "text", {"results": None}, {"results": [1, 2]}, {"results": [{"id": 1}]}])
def test_valid_json_of_the_wrong_shape_gives_local_results(client, db, tmdb_override, body):
    add_movie(db, "Dune")
    real_client, _ = make_client(httpx.Response(200, content=json.dumps(body).encode()))
    tmdb_override(real_client)
    response = TestClient(app, raise_server_exceptions=False).get("/movies?q=dune")
    assert response.status_code == 200, response.text
    assert [m["title"] for m in response.json()["items"]] == ["Dune"]


@pytest.fixture
def tmdb_override(client):
    def use(fake):
        app.dependency_overrides[get_tmdb] = lambda: fake

    return use


def test_a_failed_details_request_is_not_repeated_at_once(client, db, tmdb_override):
    movie = add_movie(db, "Dune", tmdb_id=5_000_001)
    fake = FakeTMDB(fail=True)
    tmdb_override(fake)
    for _ in range(4):
        assert client.get(f"/movies/{movie.id}").json()["title"] == "Dune"
    assert fake.calls == [("details", 5_000_001)]


def test_a_film_tmdb_does_not_have_is_asked_once_and_does_not_open_the_breaker(client, db, tmdb_override):
    films = [add_movie(db, f"F{i}", tmdb_id=5_100_000 + i) for i in range(5)]
    ids = [f.id for f in films]
    fake = FakeTMDB()
    tmdb_override(fake)
    for movie_id in ids * 2:
        assert client.get(f"/movies/{movie_id}").status_code == 200
    assert len(fake.calls) == 5 and not catalog_fill.breaker.is_open


def test_after_three_failures_tmdb_is_left_alone(client, db, tmdb_override):
    fake = FakeTMDB(fail=True)
    tmdb_override(fake)
    for i in range(6):
        assert client.get(f"/movies?q=query{i}").status_code == 200
    assert len(fake.calls) == 3 and catalog_fill.breaker.is_open


def test_the_breaker_opens_and_closes():
    now = [0.0]
    breaker = catalog_fill.Breaker(threshold=3, cooldown=60, clock=lambda: now[0])
    breaker.failure()
    breaker.failure()
    breaker.success()  # only failures IN A ROW count
    breaker.failure()
    breaker.failure()
    assert not breaker.is_open
    breaker.failure()
    assert breaker.is_open
    now[0] = 59.9
    assert breaker.is_open
    now[0] = 60.0
    assert not breaker.is_open


def test_the_cache_is_bounded_and_expires():
    now = [0.0]
    cache = TTLCache(3, clock=lambda: now[0])
    for key in "abc":
        cache.add(key, 10)
    assert "a" in cache  # recently used: survives the next eviction
    cache.add("d", 10)
    assert len(cache) == 3 and "b" not in cache and "a" in cache
    for i in range(1000):
        cache.add(i, 10)
    assert len(cache) == 3
    now[0] = 10.0
    assert 999 not in cache and len(cache) == 2


@pytest.mark.parametrize("limit_name", ["PER_IP", "EVERYONE"])
def test_over_budget_means_local_results(client, db, tmdb_override, monkeypatch, limit_name):
    add_movie(db, "Dune")
    name = "tmdb:ip" if limit_name == "PER_IP" else "tmdb:all"
    monkeypatch.setattr(catalog_fill, limit_name, ratelimit.Limit(name, 2, 600))
    fake = FakeTMDB()
    tmdb_override(fake)
    for q in ("dune", "one", "two", "three"):
        assert client.get(f"/movies?q={q}").status_code == 200
    assert len(fake.calls) == 2
    assert client.get("/movies?q=dune").json()["total"] == 1


DETAILS = {
    "id": 5_200_001,
    "title": "Dune",
    "release_date": "2021-09-15",
    "runtime": 155,
    "genres": [{"id": 999_001, "name": "Space Opera"}],
    "credits": {},
    "videos": {},
}


def test_an_unknown_genre_in_details_is_added(client, db, tmdb_override):
    movie = add_movie(db, "Dune", tmdb_id=5_200_001)
    tmdb_override(FakeTMDB(details_by_id={5_200_001: DETAILS}))
    body = client.get(f"/movies/{movie.id}").json()
    assert body["genres"] == ["Space Opera"] and body["runtime_minutes"] == 155
    assert db.scalar(select(Genre.tmdb_id).where(Genre.name == "Space Opera")) == 999_001


class PoolSpy(FakeTMDB):
    """Records how many database connections are in use while TMDB is asked."""

    def __init__(self, pool, **kwargs):
        super().__init__(**kwargs)
        self.pool, self.in_use = pool, []
        self.lock = threading.Lock()

    def search(self, query, page=1):
        self.in_use.append(self.pool.checkedout())
        return super().search(query, page)

    def details(self, tmdb_id):
        self.in_use.append(self.pool.checkedout())
        return super().details(tmdb_id)


@pytest.fixture
def pooled(engine):
    """A real pool and real sessions, with committed data, cleaned up after."""
    assert engine.url.database.startswith("reelmind_test")
    real = create_engine(engine.url, pool_size=2)
    factory = sessionmaker(bind=real, autoflush=False)

    def per_request():
        with factory() as session:
            yield session

    def clean():
        with real.begin() as conn:
            conn.execute(text("TRUNCATE movies, users, groups, rate_limit_hits RESTART IDENTITY CASCADE"))
            conn.execute(text("DELETE FROM genres WHERE name = 'Space Opera'"))

    clean()
    app.dependency_overrides[get_db] = per_request
    yield real, factory
    app.dependency_overrides.clear()
    clean()
    real.dispose()


def test_no_database_connection_is_held_during_a_tmdb_call(pooled):
    real, factory = pooled
    with factory() as db:
        movie_id = add_movie(db, "Dune", tmdb_id=5_200_001).id
        db.commit()
    spy = PoolSpy(real.pool, details_by_id={5_200_001: DETAILS})
    app.dependency_overrides[get_tmdb] = lambda: spy
    http = TestClient(app)
    assert http.get("/movies?q=dune").status_code == 200
    assert http.get(f"/movies/{movie_id}").json()["runtime_minutes"] == 155
    assert [c[0] for c in spy.calls] == ["search", "details"]
    assert spy.in_use == [0, 0]
    assert real.pool.checkedout() == 0
    with factory() as db:
        assert db.get(Movie, movie_id).details_fetched_at is not None


def test_no_token_means_no_client(monkeypatch):
    monkeypatch.setattr(tmdb_module.settings, "tmdb_read_token", None)
    assert get_tmdb() is None
