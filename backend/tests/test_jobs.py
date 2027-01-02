"""The job queue, idempotency keys and the daily cleaning."""

import logging
import uuid
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select

from app import housekeeping, jobs, mailer
from app.config import settings
from app.models import DiaryEntry, EmailToken, Group, IdempotencyKey, Job, Notification, User
from tests.helpers_tdd import PASSWORD, auth, cheap_hashing, make_user  # noqa: F401
from tests.test_movies import add_movie


@pytest.fixture
def alice(db):
    return make_user(db, "alice", password=PASSWORD)


def rows(db, model) -> int:
    return db.scalar(select(func.count()).select_from(model))


def run(db):
    return jobs.run_due(lambda: nullcontext(db))


def make_due(db):
    db.scalar(select(Job).execution_options(populate_existing=True)).run_at = datetime.now(UTC) - timedelta(days=1)
    db.commit()


# ---------- jobs ----------


def test_a_failing_job_is_tried_again_later_then_kept_as_failed(db, monkeypatch, caplog):
    def broken(_, payload):
        raise RuntimeError("could not reach alice@example.com")

    monkeypatch.setitem(jobs._handlers, "note", broken)
    monkeypatch.setattr(logging.getLogger("reelmind"), "propagate", True)
    db.add(Job(kind="note", payload={"user_id": 1}))
    db.commit()
    wait = run(db)
    assert 0 < wait <= 30
    assert run(db) > 0  # not due yet: not tried
    for _ in jobs.RETRY_AFTER:
        make_due(db)
        run(db)
    job = db.scalar(select(Job).execution_options(populate_existing=True))
    assert (job.attempts, job.locked_until) == (5, None) and job.failed_at
    assert run(db) is None  # given up: not due, now or later
    assert "alice@" not in caplog.text and "RuntimeError" in str([r.__dict__.get("fields") for r in caplog.records])


def test_deleting_a_picture_is_never_given_up(db, monkeypatch):
    def broken(*_):
        raise RuntimeError

    monkeypatch.setitem(jobs._handlers, "delete_file", broken)
    db.add(Job(kind="delete_file", payload={"name": "a.webp"}, attempts=7))
    db.commit()
    assert run(db) > 23 * 3600
    assert db.scalar(select(Job.failed_at)) is None


def test_a_job_whose_server_died_is_taken_over(db, monkeypatch):
    done = []
    monkeypatch.setitem(jobs._handlers, "note", lambda _, payload: done.append(1))
    now = datetime.now(UTC)
    # run_at in the past too: inside one test transaction now() stands still.
    db.add(Job(kind="note", run_at=now - timedelta(hours=1), locked_until=now + timedelta(minutes=4)))
    db.commit()
    assert run(db) > 60 and not done  # another worker has it
    db.scalar(select(Job)).locked_until = now - timedelta(days=1)
    db.commit()
    assert run(db) is None and done == [1]


def test_a_reset_email_survives_a_mail_outage(client, db, alice, monkeypatch):
    sent, down = [], [True]

    def send(to, subject, body):
        if down[0]:
            raise mailer.MailError("down")
        sent.append((to, body))

    monkeypatch.setattr(settings, "email_backend", "log")
    monkeypatch.setattr(mailer, "send", send)
    ask = lambda: client.post("/auth/password-reset/request", json={"email": "alice@example.com"})  # noqa: E731
    assert ask().status_code == 202
    job = db.scalar(select(Job))
    assert job.payload == {"user_id": alice.id}  # no token, no address
    ask()  # impatient: the first one is still on its way
    assert rows(db, Job) == 1
    down[0] = False
    ask()  # asking again tries the waiting one now, not at its next retry
    assert [to for to, _ in sent] == ["alice@example.com"] and rows(db, Job) == 0
    token = sent[0][1].split("#token=")[1].split()[0]
    confirm = client.post("/auth/password-reset/confirm", json={"token": token, "new_password": "a new password 1"})
    assert confirm.status_code == 204


def test_no_email_to_someone_who_left(client, db, alice, monkeypatch):
    monkeypatch.setattr(settings, "email_backend", "log")
    monkeypatch.setattr(mailer, "send", lambda *_: pytest.fail("sent"))
    db.add(Job(kind="verify_email", payload={"user_id": alice.id + 1000}))
    db.add(Job(kind="reset_password", payload={"user_id": alice.id + 1000}))
    db.commit()
    assert run(db) is None
    assert rows(db, EmailToken) == 0


# ---------- idempotency keys ----------


def key(value=None) -> dict:
    return {"Idempotency-Key": value or str(uuid.uuid4())}


def test_a_repeated_diary_request_is_one_watch(client, db, alice):
    film = add_movie(db)
    body = {"movie_id": film.id, "watched_on": "2026-12-01"}
    same = {**auth(alice), **key()}
    first, again = (client.post("/me/diary", json=body, headers=same) for _ in range(2))
    assert (first.status_code, first.json()) == (again.status_code, again.json())
    assert first.status_code == 201 and rows(db, DiaryEntry) == 1
    # Another key, or none (an older website): a real rewatch.
    assert client.post("/me/diary", json=body, headers={**auth(alice), **key()}).json()["rewatch"] is True
    assert client.post("/me/diary", json=body, headers=auth(alice)).status_code == 201
    assert rows(db, DiaryEntry) == 3


def test_a_repeated_group_request_is_one_group(client, db, alice):
    same = {**auth(alice), **key()}
    first, again = (client.post("/groups", json={"name": "Noir"}, headers=same) for _ in range(2))
    assert first.status_code == again.status_code == 201 and first.json()["id"] == again.json()["id"]
    assert rows(db, Group) == 1


def test_a_key_belongs_to_one_request_of_one_person(client, db, alice):
    film, bob = add_movie(db), make_user(db, "bob")
    same = key()
    body = {"movie_id": film.id, "watched_on": "2026-12-01"}
    mine = client.post("/me/diary", json=body, headers={**auth(alice), **same})
    # Changed content, and another route.
    for path, other in (("/me/diary", {**body, "watched_on": "2026-12-02"}), ("/groups", {"name": "Noir"})):
        answer = client.post(path, json=other, headers={**auth(alice), **same})
        assert (answer.status_code, answer.json()["code"]) == (422, "idempotency_mismatch")
    # Bob using Alice's key gets his own entry, not a look at hers.
    his = client.post("/me/diary", json=body, headers={**auth(bob), **same})
    assert his.status_code == 201 and his.json()["id"] != mine.json()["id"]
    assert client.post("/me/diary", json=body, headers={**auth(alice), **key("not-a-uuid")}).status_code == 422


def test_a_refused_request_does_not_use_up_its_key(client, db, alice):
    same = {**auth(alice), **key()}
    body = {"movie_id": 999999, "watched_on": "2026-12-01"}
    assert client.post("/me/diary", json=body, headers=same).status_code == 404
    assert rows(db, IdempotencyKey) == 0


def test_repeating_after_the_entry_was_deleted_does_not_bring_it_back(client, db, alice):
    film, same = add_movie(db), {**auth(alice), **key()}
    body = {"movie_id": film.id, "watched_on": "2026-12-01"}
    entry = client.post("/me/diary", json=body, headers=same).json()["id"]
    client.delete(f"/me/diary/{entry}", headers=auth(alice))
    assert client.post("/me/diary", json=body, headers=same).status_code == 404
    assert rows(db, DiaryEntry) == 0


def test_deleting_the_account_deletes_its_keys(client, db, alice):
    client.post("/groups", json={"name": "Noir"}, headers={**auth(alice), **key()})
    assert rows(db, IdempotencyKey) == 1
    gone = client.post("/auth/delete-account", json={"password": PASSWORD}, headers=auth(alice))
    assert gone.status_code == 204 and rows(db, User) == 0 and rows(db, IdempotencyKey) == 0


# ---------- cleaning, and limits on lists without pages ----------


def test_cleaning_removes_only_what_is_old(db, alice):
    bob, now = make_user(db, "bob"), datetime.now(UTC)
    for days in (1, 89, 91, 400):
        db.add(
            Notification(
                user_id=alice.id, actor_id=bob.id, kind="connection_request", created_at=now - timedelta(days=days)
            )
        )
    db.add(IdempotencyKey(user_id=1, key=uuid.uuid4(), request_hash="x", created_at=now - timedelta(days=2)))
    db.add(IdempotencyKey(user_id=1, key=uuid.uuid4(), request_hash="x"))
    db.add(Job(kind="note", failed_at=now - timedelta(days=31)))
    db.add(Job(kind="note", run_at=now - timedelta(days=400)))  # old, but still to be done
    db.commit()
    assert housekeeping.clean(db) == {"notifications": 2, "idempotency_keys": 1, "jobs": 1}
    assert housekeeping.clean(db) == {}
    assert (rows(db, Notification), rows(db, IdempotencyKey), rows(db, Job)) == (2, 1, 1)


def test_cleaning_in_batches(db, alice, monkeypatch):
    monkeypatch.setattr(housekeeping, "BATCH", 2)
    old = datetime.now(UTC) - timedelta(days=100)
    db.add_all(
        [Notification(user_id=alice.id, actor_id=alice.id, kind="group_invite", created_at=old) for _ in range(5)]
    )
    db.commit()
    assert housekeeping.clean(db) == {"notifications": 5}


def test_a_full_watchlist_and_too_many_groups(client, db, alice, monkeypatch):
    monkeypatch.setattr("app.routers.me.MAX_WATCHLIST", 1)
    monkeypatch.setattr("app.group_rules.MAX_GROUPS", 1)
    one, two = add_movie(db, tmdb_id=1), add_movie(db, tmdb_id=2)
    put = lambda film: client.put(f"/me/watchlist/{film.id}", headers=auth(alice)).status_code  # noqa: E731
    assert [put(one), put(two), put(one)] == [204, 409, 204]  # already saved: still fine
    create = lambda: client.post("/groups", json={"name": "Noir"}, headers=auth(alice)).status_code  # noqa: E731
    assert [create(), create()] == [201, 409]


def test_taking_a_film_off_the_group_watchlist_twice_does_not_recommend_it(client, db, alice):
    film = add_movie(db)
    group = client.post("/groups", json={"name": "Noir"}, headers=auth(alice)).json()["id"]
    url = f"/groups/{group}/movies/{film.id}"
    assert client.put(url, json={"on_watchlist": True}, headers=auth(alice)).status_code == 200
    assert client.put(url, json={"on_watchlist": False}, headers=auth(alice)).status_code == 200
    assert client.put(url, json={"on_watchlist": False}, headers=auth(alice)).status_code == 404
    assert client.get(f"/groups/{group}/movies", headers=auth(alice)).json()["items"] == []
