"""REAL parallel requests: separate connections, committed data, threads.

The normal `client` fixture shares one rolled-back session, which can't show a
race. Here every request gets its own session on its own connection, and the
tables are truncated afterwards so the other tests still start empty.
"""

import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, func, select, text
from sqlalchemy.orm import sessionmaker

from app import catalog_fill, jobs, security
from app.config import settings
from app.database import get_db
from app.errors import ApiError
from app.main import app
from app.models import Connection, DiaryEntry, Group, GroupMember, GroupMovie, Job, User
from app.tmdb import get_tmdb
from tests.helpers_tdd import PASSWORD, auth, cheap_hashing, connect, make_user  # noqa: F401
from tests.test_movies import add_movie

TABLES = "users, movies, groups, rate_limit_hits, jobs, idempotency_keys"


@pytest.fixture(scope="module")
def real_engine(engine):
    url = engine.url
    assert url.database.startswith("reelmind_test"), "never truncate anything but a test database"
    real = create_engine(
        url,
        pool_size=40,
        max_overflow=20,
        connect_args={"options": "-c statement_timeout=15000 -c lock_timeout=8000"},
    )
    yield real
    real.dispose()


@pytest.fixture
def real(real_engine):
    """A session factory; the app uses it too, one new session per request."""
    factory = sessionmaker(bind=real_engine, autoflush=False)

    def per_request():
        with factory() as session:
            yield session

    def truncate():
        with real_engine.begin() as conn:
            conn.execute(text(f"TRUNCATE {TABLES} RESTART IDENTITY CASCADE"))

    truncate()
    app.dependency_overrides[get_db] = per_request
    app.dependency_overrides[get_tmdb] = lambda: None
    catalog_fill.reset()
    yield factory
    app.dependency_overrides.clear()
    truncate()


@pytest.fixture
def setup(real):
    """A session for arranging data (committed, so requests can see it)."""
    with real(expire_on_commit=False) as session:
        yield session


def together(*calls):
    """Run the calls at the same moment; each gets its own TestClient."""
    barrier = threading.Barrier(len(calls))

    def run(call):
        client = TestClient(app)
        barrier.wait(timeout=10)
        return call(client)

    with ThreadPoolExecutor(len(calls)) as pool:
        return list(pool.map(run, calls))


def count(real, model, *where) -> int:
    with real() as session:
        return session.scalar(select(func.count()).select_from(model).where(*where))


def owners(real, group_id) -> int:
    return count(real, GroupMember, GroupMember.group_id == group_id, GroupMember.role == "owner")


def cookie(raw) -> dict:
    return {"Cookie": f"rm_refresh={raw}"}


def register(name):
    response = TestClient(app).post(
        "/auth/register", json={"username": name, "email": f"{name}@example.com", "password": PASSWORD}
    )
    assert response.status_code == 201, response.text
    return response.cookies["rm_refresh"], {"Authorization": f"Bearer {response.json()['access_token']}"}


# ---------- refresh tokens ----------


def test_two_refreshes_with_one_token_give_one_200_and_one_superseded(real):
    raw, _ = register("alice")
    for attempt in range(15):

        def call(client, token=raw):
            return client.post("/auth/refresh", headers=cookie(token))

        results = together(call, call)
        assert sorted(r.status_code for r in results) == [200, 409], (attempt, [r.text for r in results])
        winner, loser = sorted(results, key=lambda r: r.status_code)
        assert loser.json()["code"] == "refresh_superseded"
        raw = winner.cookies["rm_refresh"]


# ---------- login ----------


def test_parallel_wrong_logins_cannot_exceed_the_limit(real, setup):
    make_user(setup, "alice", password=PASSWORD)

    def guess(client):
        return client.post("/auth/login", json={"email": "alice@example.com", "password": "wrong password"})

    codes = [r.status_code for r in together(*[guess] * 30)]
    assert codes.count(401) == 10 and codes.count(429) == 20, codes


class CountingHasher:
    def __init__(self):
        self.running = self.peak = 0
        self.lock = threading.Lock()

    def _work(self):
        with self.lock:
            self.running += 1
            self.peak = max(self.peak, self.running)
        time.sleep(0.03)
        with self.lock:
            self.running -= 1

    def hash(self, password):
        self._work()
        return "hash"

    def verify(self, password_hash, password):
        self._work()
        return True


def test_only_the_configured_number_of_hashes_run_at_once(monkeypatch):
    fake = CountingHasher()
    monkeypatch.setattr(security, "_hasher", fake)
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(security.hash_password, ["x"] * 8))
        list(pool.map(lambda _: security.verify_password("hash", "x"), range(8)))
    assert fake.peak == settings.password_hash_concurrency


def test_a_flood_of_hashes_is_turned_away_at_once(monkeypatch):
    """Waiting requests occupy server threads, so only a few may wait."""
    monkeypatch.setattr(security, "_queue", threading.BoundedSemaphore(1))
    security._queue.acquire()
    with pytest.raises(ApiError) as error:
        security.hash_password("x")
    assert error.value.status_code == 503 and error.value.code == "busy"
    security._queue.release()
    assert security.hash_password("x")


def test_a_hash_that_waits_too_long_is_refused_as_busy(monkeypatch):
    gate = threading.BoundedSemaphore(1)
    monkeypatch.setattr(security, "_gate", gate)
    monkeypatch.setattr(security, "HASH_WAIT_SECONDS", 0.05)
    gate.acquire()
    with pytest.raises(ApiError) as error:
        security.hash_password("x")
    assert error.value.status_code == 503 and error.value.code == "busy"
    gate.release()
    assert security.hash_password("x")  # the refusal did not leak a slot


# ---------- connections ----------


def test_both_asking_at_once_makes_one_accepted_connection(real, setup):
    for i in range(10):
        a, b = make_user(setup, f"a{i}"), make_user(setup, f"b{i}")
        results = together(
            lambda c, a=a, b=b: c.put(f"/me/connections/{b.username}", headers=auth(a)),
            lambda c, a=a, b=b: c.put(f"/me/connections/{a.username}", headers=auth(b)),
        )
        assert [r.status_code for r in results] == [200, 200], [r.text for r in results]
        with real() as session:
            rows = session.scalars(select(Connection).where(Connection.user_low_id == a.id)).all()
        assert [(r.user_high_id, r.status) for r in rows] == [(b.id, "accepted")], (i, [r.json() for r in results])


# ---------- groups ----------


def make_group(session, owner, *members, visibility="public", admins=()):
    group = Group(name="Club", visibility=visibility)
    session.add(group)
    session.flush()
    session.add(GroupMember(group_id=group.id, user_id=owner.id, role="owner"))
    for user in members:
        role = "admin" if user in admins else "member"
        session.add(GroupMember(group_id=group.id, user_id=user.id, role=role))
    session.commit()
    return group.id


def test_the_same_film_shared_by_two_members_at_once_is_one_row(real, setup):
    a, b = make_user(setup, "alice"), make_user(setup, "bob")
    group_id = make_group(setup, a, b)
    for i in range(8):
        film = add_movie(setup, f"Film {i}")
        setup.commit()

        def share(user, film_id=film.id):
            return lambda c: c.put(f"/groups/{group_id}/movies/{film_id}", json={}, headers=auth(user))

        results = together(share(a), share(b))
        assert [r.status_code for r in results] == [200, 200], [r.text for r in results]
        assert count(real, GroupMovie, GroupMovie.movie_id == film.id) == 1


def test_joining_twice_at_once_makes_one_membership(real, setup):
    owner, joiner = make_user(setup, "owner"), make_user(setup, "joiner")
    group_id = make_group(setup, owner)

    def join(c):
        return c.post(f"/groups/{group_id}/join", headers=auth(joiner))

    results = together(join, join, join, join)
    assert [r.status_code for r in results] == [200] * 4, [r.text for r in results]
    assert count(real, GroupMember, GroupMember.group_id == group_id) == 2


RACES = {
    "transfer to two people": (
        lambda g, o, m, n: ("post", f"/groups/{g}/transfer", o, {"username": m.username}),
        lambda g, o, m, n: ("post", f"/groups/{g}/transfer", o, {"username": n.username}),
    ),
    "transfer and the new owner leaves": (
        lambda g, o, m, n: ("post", f"/groups/{g}/transfer", o, {"username": m.username}),
        lambda g, o, m, n: ("post", f"/groups/{g}/leave", m, None),
    ),
    "transfer and removal of the new owner": (
        lambda g, o, m, n: ("post", f"/groups/{g}/transfer", o, {"username": m.username}),
        lambda g, o, m, n: ("delete", f"/groups/{g}/members/{m.username}", o, None),
    ),
    "admin removes the person being made owner": (
        lambda g, o, m, n: ("post", f"/groups/{g}/transfer", o, {"username": m.username}),
        lambda g, o, m, n: ("delete", f"/groups/{g}/members/{m.username}", n, None),
    ),
    "owner leaves while transferring": (
        lambda g, o, m, n: ("post", f"/groups/{g}/transfer", o, {"username": m.username}),
        lambda g, o, m, n: ("post", f"/groups/{g}/leave", o, None),
    ),
}


def request_of(spec):
    method, url, user, body = spec
    headers = auth(user)
    return lambda c: c.request(method.upper(), url, headers=headers, json=body)


@pytest.mark.parametrize("race", RACES)
def test_group_races_keep_exactly_one_owner(real, setup, race):
    for i in range(6):
        o, m, n = (make_user(setup, f"{x}{i}") for x in "omn")
        group_id = make_group(setup, o, m, n, admins=(n,))
        first, second = RACES[race]
        results = together(request_of(first(group_id, o, m, n)), request_of(second(group_id, o, m, n)))
        assert all(r.status_code < 500 for r in results), [r.text for r in results]
        assert owners(real, group_id) == 1, (race, [r.text for r in results])


def test_deleting_the_owner_while_the_heir_leaves_keeps_one_owner(real, setup):
    for i in range(6):
        o = make_user(setup, f"o{i}", password=PASSWORD)
        heir, other = make_user(setup, f"h{i}"), make_user(setup, f"x{i}")
        group_id = make_group(setup, o, heir, other, admins=(heir,))
        results = together(
            request_of(("post", "/auth/delete-account", o, {"password": PASSWORD})),
            request_of(("post", f"/groups/{group_id}/leave", heir, None)),
        )
        assert all(r.status_code < 500 for r in results), [r.text for r in results]
        assert owners(real, group_id) == 1, [r.text for r in results]


# ---------- forced interleavings (deadlocks that random timing rarely hits) ----------


def interleave(real_engine, first, first_pause, second, second_mark):
    """Run `first` until it executes a statement matching first_pause, hold it
    there, start `second`, and release `first` once `second` has executed a
    statement matching second_mark (or after 3 s, if it is blocked)."""
    paused, marked = threading.Event(), threading.Event()
    database_errors = []

    def on_error(context):
        database_errors.append(type(context.original_exception).__name__)

    def hook(conn, cursor, statement, parameters, context, executemany):
        sql = " ".join(statement.split())
        if not paused.is_set() and first_pause(sql):
            paused.set()
            marked.wait(timeout=3)
        elif paused.is_set() and not marked.is_set() and second_mark(sql):
            marked.set()
            time.sleep(0.3)

    event.listen(real_engine, "after_cursor_execute", hook)
    event.listen(real_engine, "handle_error", on_error)
    try:
        with ThreadPoolExecutor(2) as pool:
            one = pool.submit(first, TestClient(app))
            assert paused.wait(timeout=10), "the first request never reached the pause point"
            two = pool.submit(second, TestClient(app))
            return one.result(timeout=40), two.result(timeout=40), database_errors
    finally:
        event.remove(real_engine, "after_cursor_execute", hook)
        event.remove(real_engine, "handle_error", on_error)


def test_logout_all_during_a_refresh_succeeds_and_ends_everything(real, real_engine):
    raw, headers = register("alice")
    refreshed, logged_out, errors = interleave(
        real_engine,
        lambda c: c.post("/auth/refresh", headers=cookie(raw)),
        lambda sql: sql.startswith("UPDATE refresh_tokens") and "replaced" in sql,
        lambda c: c.post("/auth/logout-all", headers=headers),
        lambda sql: sql.startswith("UPDATE users SET token_version"),
    )
    assert (logged_out.status_code, refreshed.status_code < 500) == (204, True), (
        errors,
        logged_out.text,
        refreshed.text,
    )
    if refreshed.status_code == 200:  # it went first: what it issued must be dead too
        again = TestClient(app).post("/auth/refresh", headers=cookie(refreshed.cookies["rm_refresh"]))
        assert again.status_code == 401


def test_deleting_an_account_while_someone_posts_in_its_group(real, real_engine, setup):
    owner = make_user(setup, "owner", password=PASSWORD)
    member = make_user(setup, "member")
    group_id = make_group(setup, owner, member)
    film = add_movie(setup, "Heat")
    setup.commit()
    share = request_of(("put", f"/groups/{group_id}/movies/{film.id}", member, {}))
    delete = request_of(("post", "/auth/delete-account", owner, {"password": PASSWORD}))
    shared, deleted, errors = interleave(
        real_engine,
        share,
        lambda sql: "FROM groups" in sql and "FOR UPDATE" in sql,
        delete,
        lambda sql: "FROM users" in sql and sql.endswith("UPDATE"),
    )
    assert (shared.status_code, deleted.status_code) == (200, 204), (errors, shared.text, deleted.text)
    assert count(real, User) == 1 and owners(real, group_id) == 1


def test_the_same_diary_request_twice_at_once_makes_one_entry(real, setup):
    alice, film = make_user(setup, "alice"), add_movie(setup)
    setup.commit()
    headers = {**auth(alice), "Idempotency-Key": "5f0c6a52-9a51-4df1-9d7c-0f0b52d5a001"}
    body = {"movie_id": film.id, "watched_on": "2026-12-01"}
    answers = together(*[lambda c: c.post("/me/diary", json=body, headers=headers)] * 6)
    assert [a.status_code for a in answers] == [201] * 6
    assert len({a.json()["id"] for a in answers}) == 1
    assert count(real, DiaryEntry) == 1


def test_two_workers_never_do_the_same_job(real, setup, monkeypatch):
    done = []
    monkeypatch.setitem(jobs._handlers, "note", lambda db, payload: (time.sleep(0.01), done.append(payload["n"])))
    setup.add_all([Job(kind="note", payload={"n": n}) for n in range(20)])
    setup.commit()
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(lambda _: jobs.run_due(real), range(4)))
    assert sorted(done) == list(range(20))
    assert count(real, Job) == 0


def test_the_worker_runs_a_job_when_told_and_stops(real, setup, monkeypatch):
    done = threading.Event()
    monkeypatch.setitem(jobs._handlers, "note", lambda db, payload: done.set())
    monkeypatch.setattr(jobs, "run_due", lambda run=jobs.run_due: run(real))
    monkeypatch.setattr(jobs, "SessionLocal", real)
    worker = jobs.Worker(lambda db: None)
    worker.start()
    try:
        time.sleep(0.2)  # it has looked, found nothing, and sleeps
        setup.add(Job(kind="note", payload={}))
        setup.commit()
        assert not done.wait(0.2)
        worker.wake()
        assert done.wait(5)
    finally:
        worker.stop()
    assert not worker._thread.is_alive()
