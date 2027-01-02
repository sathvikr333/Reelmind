"""Work that must happen even if the server restarts: a small job queue.

A route adds a row to `jobs` in the SAME transaction as the change that needs
it, so the two can't get separated. After the response a worker thread in the
API runs the job, and tries again later if it fails.

Why Postgres and not Redis or Celery: we already run Postgres, and it can do
this well. `FOR UPDATE SKIP LOCKED` lets several copies of the API share one
queue: each takes a different job.

The worker doesn't poll. Asking the database every few seconds would keep the
free one awake all month. It sleeps until a route says there is work, a retry
is due, or the daily cleaning is.

A job can run twice (a crash after the work, before the row is deleted), so a
handler must cope with that. Payloads hold ids only: never a token, an
address or a password.
"""

import logging
import threading
import time
from collections.abc import Callable
from contextlib import AbstractContextManager
from datetime import timedelta

from fastapi import BackgroundTasks, Depends
from sqlalchemy import and_, case, delete, func, or_, select, update
from sqlalchemy.orm import Session

from app import error_tracking
from app.database import SessionLocal, get_db
from app.models import Job
from app.tracing import span

log = logging.getLogger("reelmind.jobs")

# How long to wait after each failure. After the last one the job is given up
# and kept for a month, so its failure can be looked into.
RETRY_AFTER = (timedelta(seconds=30), timedelta(minutes=2), timedelta(minutes=10), timedelta(hours=1))
# A job taken by a server that died is free again after this.
LEASE = timedelta(minutes=5)
ONCE_A_DAY = timedelta(days=1)
CLEAN_FIRST = 60.0
CLEAN_EVERY = 24 * 60 * 60.0
AFTER_ERROR = 60.0  # the database didn't answer: seconds until we look again

Handler = Callable[[Session, dict], None]
_handlers: dict[str, Handler] = {}
_never_give_up: set[str] = set()


def handler(kind: str, *, never_give_up: bool = False):
    """Decorator: this function does the jobs of this kind. `never_give_up`:
    after the usual tries, once a day until it works."""

    def register(function: Handler) -> Handler:
        _handlers[kind] = function
        if never_give_up:
            _never_give_up.add(kind)
        return function

    return register


class Queue:
    """What a route uses: Depends(get_queue), then queue.add(...)."""

    def __init__(self, db: Session, tasks: BackgroundTasks) -> None:
        self._db, self._tasks = db, tasks

    def add(self, kind: str, **payload) -> None:
        """The caller commits. Background tasks run after the response, so by
        then the job is saved and the worker can see it."""
        if kind not in _handlers:  # a typo should fail here, not in the worker
            raise KeyError(kind)
        self._db.add(Job(kind=kind, payload=payload))
        self._tasks.add_task(_kick)

    def hurry(self, kind: str, **payload) -> bool:
        """Is a job like this still to be done? Then try it now, not at its
        next retry. The caller commits."""
        found = self._db.execute(
            update(Job)
            .where(Job.kind == kind, Job.failed_at.is_(None), Job.payload.contains(payload))
            .values(run_at=func.least(Job.run_at, func.now()))
            .execution_options(synchronize_session=False)
        ).rowcount
        if found:
            self._tasks.add_task(_kick)
        return found > 0


def get_queue(tasks: BackgroundTasks, db: Session = Depends(get_db)) -> Queue:
    return Queue(db, tasks)


def _kick() -> None:
    kick()  # looked up on every call, so tests can replace it


# ---------- doing the work ----------


def _take(db: Session) -> Job | None:
    """The next job that is due, now ours for the length of a lease."""
    due = (
        select(Job.id)
        .where(
            Job.failed_at.is_(None),
            Job.run_at <= func.now(),
            or_(Job.locked_until.is_(None), Job.locked_until < func.now()),
        )
        .order_by(Job.run_at, Job.id)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    job = db.scalar(
        update(Job)
        .where(Job.id == due.scalar_subquery())
        .values(locked_until=func.now() + LEASE, attempts=Job.attempts + 1)
        .returning(Job)
        .execution_options(synchronize_session=False, populate_existing=True)
    )
    if job is not None:
        db.expunge(job)  # keep reading it without going back to the database
    db.commit()
    return job


def _run(db: Session, job: Job) -> None:
    # Only the attempt that still holds the job may write its outcome: after a
    # very slow run another worker may have taken over.
    mine = and_(Job.id == job.id, Job.attempts == job.attempts)
    try:
        with span(f"job {job.kind}"):
            _handlers[job.kind](db, job.payload)
        db.execute(delete(Job).where(mine))
        db.commit()
    except Exception as error:
        db.rollback()
        # An error can say that trying again is useless (a refused address).
        last = job.attempts > len(RETRY_AFTER) or not getattr(error, "retryable", True)
        again = ONCE_A_DAY if job.attempts > len(RETRY_AFTER) else RETRY_AFTER[job.attempts - 1]
        if job.kind in _never_give_up:
            last = False
        # The type only: a message could quote an address.
        log.log(
            logging.ERROR if last else logging.WARNING,
            "job failed",
            extra={
                "fields": {
                    "job": job.id,
                    "kind": job.kind,
                    "attempt": job.attempts,
                    "error": type(error).__name__,
                    "gave_up": last,
                }
            },
        )
        if last:
            error_tracking.report(error, job=job.kind)
        outcome = {"failed_at": func.now()} if last else {"run_at": func.now() + again}
        db.execute(update(Job).where(mine).values(locked_until=None, **outcome))
        db.commit()


def run_due(sessions: Callable[[], AbstractContextManager[Session]] = SessionLocal) -> float | None:
    """Do everything that is due. Returns the seconds until the next job, or
    None when there is none."""
    with sessions() as db:
        while job := _take(db):
            _run(db, job)
        free_at = case((Job.locked_until > Job.run_at, Job.locked_until), else_=Job.run_at)
        wait = db.scalar(select(func.extract("epoch", func.min(free_at) - func.now())).where(Job.failed_at.is_(None)))
        db.commit()
        return None if wait is None else max(0.0, float(wait))


# ---------- the worker ----------


class Worker:
    def __init__(self, clean: Callable[[Session], None]) -> None:
        self._clean = clean
        self._wake = threading.Event()
        self._stopping = False
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self._stopping = False
        self._thread = threading.Thread(target=self._loop, name="jobs", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 10) -> None:
        """Finish the current job, if it is quick; its lease covers the rest."""
        self._stopping = True
        self._wake.set()
        if self._thread:
            self._thread.join(timeout)

    def wake(self) -> None:
        self._wake.set()

    def _loop(self) -> None:
        clean_at = time.monotonic() + CLEAN_FIRST
        while not self._stopping:
            self._wake.clear()  # before looking: a job added meanwhile wakes us again
            try:
                wait = run_due()
                if time.monotonic() >= clean_at:
                    clean_at = time.monotonic() + CLEAN_EVERY
                    with SessionLocal() as db:
                        self._clean(db)
            except Exception as error:
                log.error("the job worker couldn't reach the database: %s", type(error).__name__)
                wait = AFTER_ERROR
            pause = max(0.0, clean_at - time.monotonic())
            # At least a second, so a surprise can't become a busy loop.
            self._wake.wait(max(1.0, pause if wait is None else min(wait, pause)))


_worker: Worker | None = None


def start_worker(clean: Callable[[Session], None]) -> Worker:
    global _worker
    _worker = Worker(clean)
    _worker.start()
    return _worker


def kick() -> None:
    if _worker is not None:
        _worker.wake()
