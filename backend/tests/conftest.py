"""Shared test setup (pytest loads conftest.py automatically).

Tests use their OWN database, reelmind_test, on the same Postgres server, so
they can never touch the real data. Every test runs inside a transaction that
is rolled back at the end: each test starts from empty tables, and tests can't
affect each other.
"""

import os
import re
import time
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError

from app import catalog_fill, jobs, mailer, metrics, people_info, ratelimit, rls, throttle, watch_links, watch_providers
from app.config import settings
from app.database import SessionLocal, get_db
from app.main import app
from app.tmdb import get_tmdb
from app.wikidata import get_wikidata

# REELMIND_TEST_DB lets several test runs work side by side, each with its own
# database (the suite rebuilds its schema at the start, so sharing one breaks).
TEST_DB = os.environ.get("REELMIND_TEST_DB", "reelmind_test")
assert re.fullmatch(r"reelmind_test(_[a-z0-9]+)*", TEST_DB), "test databases must be named reelmind_test..."
TEST_URL = make_url(settings.database_url).set(database=TEST_DB)
# Safety net: never run the drop_all below against the real database.
assert make_url(settings.database_url).database != TEST_DB


@pytest.fixture(scope="session")
def engine():
    """Once per test run: make sure reelmind_test exists, rebuild its tables."""
    # CREATE DATABASE can't run inside a transaction, hence AUTOCOMMIT, and it
    # must be sent while connected to another database ("postgres").
    admin = create_engine(TEST_URL.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        if not conn.scalar(text("SELECT 1 FROM pg_database WHERE datname = :n"), {"n": TEST_DB}):
            conn.execute(text(f'CREATE DATABASE "{TEST_DB}"'))
    admin.dispose()

    engine = create_engine(TEST_URL)
    # Start from nothing, then run the REAL migrations, exactly as production
    # does. That also tests the migrations, and brings in what the models
    # can't describe: the pg_trgm extension and the counter triggers.
    with engine.begin() as conn:
        conn.execute(text("DROP SCHEMA public CASCADE"))
        conn.execute(text("CREATE SCHEMA public"))
        alembic_cfg = Config(str(Path(__file__).parent.parent / "alembic.ini"))
        alembic_cfg.attributes["connection"] = conn
        command.upgrade(alembic_cfg, "head")
    yield engine
    engine.dispose()


@pytest.fixture
def db(engine):
    """A session inside a transaction that is always rolled back."""
    connection = engine.connect()
    transaction = connection.begin()
    # create_savepoint: if code under test calls commit(), it only commits a
    # savepoint INSIDE our transaction, so the rollback still undoes it.
    # Made by the app's own SessionLocal, so it has the same settings: with
    # another autoflush, tests passed for a route that failed when live.
    session = SessionLocal(bind=connection, join_transaction_mode="create_savepoint")
    yield session
    session.close()
    transaction.rollback()
    connection.close()


@pytest.fixture(autouse=True)
def frozen_clock(monkeypatch):
    """Fixed windows: without this a test could straddle two of them."""
    now = time.time()
    monkeypatch.setattr(ratelimit, "time", SimpleNamespace(time=lambda: now))


@pytest.fixture(autouse=True)
def no_leftovers(monkeypatch):
    """Counters in memory start at zero, and the whole suite may be faster
    than one visitor is allowed to be."""
    monkeypatch.setattr(settings, "requests_per_minute", 0)
    monkeypatch.setattr(settings, "redis_url", None)  # whatever .env says
    throttle.reset()
    metrics.reset()
    mailer.breaker.reset()


class FakeTMDB:
    """Stands in for app.tmdb.TMDBClient: no network, answers from dicts.

    search_results: {query: [summary, ...]}; details_by_id: {tmdb_id: details}.
    `calls` records every request, so tests can check what was asked."""

    def __init__(
        self,
        search_results=None,
        details_by_id=None,
        fail=False,
        providers_by_id=None,
        credits_by_id=None,
        people_by_id=None,
    ):
        self.search_results = search_results or {}
        self.details_by_id = details_by_id or {}
        self.providers_by_id = providers_by_id or {}
        self.credits_by_id = credits_by_id or {}
        self.people_by_id = people_by_id or {}
        self.fail = fail
        self.calls: list[tuple] = []

    def _maybe_fail(self):
        if self.fail:
            raise httpx.ConnectError("TMDB is down (fake)")

    def search(self, query, page=1):
        self.calls.append(("search", query))
        self._maybe_fail()
        return self.search_results.get(query, [])

    def details(self, tmdb_id):
        self.calls.append(("details", tmdb_id))
        self._maybe_fail()
        return self._film(self.details_by_id, tmdb_id)

    def watch_providers(self, tmdb_id):
        self.calls.append(("watch_providers", tmdb_id))
        self._maybe_fail()
        return self._film(self.providers_by_id, tmdb_id)

    def movie_credits(self, tmdb_id):
        self.calls.append(("movie_credits", tmdb_id))
        self._maybe_fail()
        return self._film(self.credits_by_id, tmdb_id)

    def person(self, person_id):
        self.calls.append(("person", person_id))
        self._maybe_fail()
        return self._film(self.people_by_id, person_id)

    def _film(self, films, tmdb_id):
        """A film the fake doesn't know is a 404, like on TMDB."""
        if tmdb_id not in films:
            response = httpx.Response(404, request=httpx.Request("GET", f"https://tmdb/movie/{tmdb_id}"))
            raise httpx.HTTPStatusError("404", request=response.request, response=response)
        return films[tmdb_id]


@pytest.fixture
def tmdb():
    """Default: NO TMDB at all (None), exactly like an API without a token.
    Tests that need TMDB override this fixture's value with a FakeTMDB."""
    return None


@pytest.fixture
def wikidata():
    """Default: no Wikidata. Its tests override this with a fake."""
    return None


@pytest.fixture
def client(db, tmdb, wikidata, monkeypatch):
    """An HTTP client for the app, whose routes use the test session and the
    test's TMDB (None or a fake): tests never call the real TMDB.

    dependency_overrides swaps a dependency for every route: this is why
    routes ask for the session and TMDB client with Depends()."""

    def request_session():
        """The test's own session, with the rights a real request has: the whole
        suite also tests the row-level security rules."""
        rls.act_as(db)
        try:
            yield db
        finally:
            # A real request's transaction is over now, and the role with it.
            # Here one transaction goes on for the whole test: change back.
            db.info.pop(rls._KEY, None)
            try:
                db.execute(rls._ENTER, {"role": "none", "user_id": ""})
            except DBAPIError:  # the request ended in a database error
                db.rollback()
                db.execute(rls._ENTER, {"role": "none", "user_id": ""})

    app.dependency_overrides[get_db] = request_session
    app.dependency_overrides[get_tmdb] = lambda: tmdb
    app.dependency_overrides[get_wikidata] = lambda: wikidata

    # There is no worker in tests: jobs run right after the response, on the
    # test's own session.
    def run_jobs():
        rls.leave(db)  # the worker isn't a visitor
        jobs.run_due(lambda: nullcontext(db))

    monkeypatch.setattr(jobs, "kick", run_jobs)
    catalog_fill.reset()  # each test starts uncached
    watch_providers.reset()
    watch_links.reset()
    people_info.reset()
    yield TestClient(app)
    app.dependency_overrides.clear()
