"""Filling gaps in our catalogue from TMDB while a visitor waits.

Rules that keep a slow or broken TMDB from hurting the rest of the site:
1. No database connection is held during a TMDB call. The pool is small, so
   ten visitors waiting on TMDB would otherwise block everyone.
2. Failures are remembered for a few minutes, so a film TMDB can't give us
   isn't asked for again on every page view.
3. After several failures in a row we stop asking for a minute (a "circuit
   breaker"): visitors get local results at once instead of a timeout each.
4. Anonymous visitors can trigger these calls, so they are budgeted per IP
   and in total. Over budget simply means "local results only".
"""

import logging
import threading
import time

import httpx
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app import catalog, ratelimit
from app.cache import TTLCache
from app.models import Movie
from app.tmdb import TMDBClient

log = logging.getLogger("reelmind.catalog")

SEARCH_OK_SECONDS = 24 * 60 * 60
RETRY_SOON_SECONDS = 5 * 60  # TMDB failed: try again in a few minutes
GONE_SECONDS = 24 * 60 * 60  # TMDB says the film doesn't exist
MIN_QUERY = 2  # "Up" and "It" are films; one letter matches everything

PER_IP = ratelimit.Limit("tmdb:ip", 60, 10 * 60)
EVERYONE = ratelimit.Limit("tmdb:all", 1500, 60 * 60)

_searched = TTLCache(5000)
_no_details = TTLCache(5000)


class Breaker:
    """Opens after `threshold` failures in a row, closes after `cooldown`."""

    def __init__(self, threshold: int = 3, cooldown: float = 60, clock=time.monotonic) -> None:
        self.threshold, self.cooldown, self._clock = threshold, cooldown, clock
        self._failures = 0
        self._open_until = 0.0
        self._lock = threading.Lock()

    @property
    def is_open(self) -> bool:
        return self._clock() < self._open_until

    def success(self) -> None:
        with self._lock:
            self._failures = 0

    def failure(self) -> None:
        with self._lock:
            self._failures += 1
            if self._failures >= self.threshold:
                self._open_until = self._clock() + self.cooldown
                self._failures = 0
                log.warning("TMDB keeps failing: not asking it for %ss", self.cooldown)

    def reset(self) -> None:
        self._failures, self._open_until = 0, 0.0


breaker = Breaker()


def reset() -> None:
    """Forget everything (tests start from a clean state)."""
    _searched.clear()
    _no_details.clear()
    breaker.reset()


def _within_budget(db: Session, ip: str) -> bool:
    allowed = ratelimit.hit(db, PER_IP, ip) <= PER_IP.max_hits
    # A visitor already over their own limit must not use up everyone's.
    allowed = allowed and ratelimit.hit(db, EVERYONE, "total") <= EVERYONE.max_hits
    db.commit()  # also gives the connection back before the network call
    return allowed


def _call(what: str, request):
    """Run one TMDB request; None if it failed (already logged)."""
    try:
        result = request()
    except httpx.HTTPStatusError as error:
        status = error.response.status_code
        if status == 404:
            breaker.success()  # TMDB is fine, the film just isn't there
            raise
        breaker.failure()
        log.warning("TMDB %s failed: HTTP %s", what, status)
        return None
    except (
        httpx.HTTPError,
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
    ) as error:  # network, or not the JSON we expect
        breaker.failure()
        log.warning("TMDB %s failed: %s", what, type(error).__name__)
        return None
    breaker.success()
    return result


def _save(db: Session, save) -> bool:
    try:
        save()
        db.commit()
        return True
    except (SQLAlchemyError, KeyError, TypeError, ValueError):
        # The visitor can still be served from what we already have.
        db.rollback()
        log.exception("could not save TMDB data")
        return False


def fill_from_search(db: Session, tmdb: TMDBClient | None, q: str, ip: str) -> None:
    """Ask TMDB about a search we haven't seen lately, and save the films it
    finds, so the database query that follows can return them."""
    key = " ".join(q.lower().split())
    if tmdb is None or len(key) < MIN_QUERY or key in _searched or breaker.is_open or not _within_budget(db, ip):
        return
    try:
        results = _call("search", lambda: tmdb.search(q))
    except httpx.HTTPStatusError:
        results = None
    saved = results is not None and _save(db, lambda: catalog.save_summaries(db, results))
    _searched.add(key, SEARCH_OK_SECONDS if saved else RETRY_SOON_SECONDS)


def load_details(db: Session, tmdb: TMDBClient | None, movie: Movie, ip: str) -> Movie:
    """A film saved from a search has no cast, runtime or trailer yet:
    fetch them once, the first time someone opens it."""
    if movie.details_fetched_at is not None or tmdb is None:
        return movie
    movie_id, tmdb_id = movie.id, movie.tmdb_id
    if tmdb_id not in _no_details and not breaker.is_open and _within_budget(db, ip):
        # From here until _save, this request holds no connection.
        try:
            details = _call("details", lambda: tmdb.details(tmdb_id))
            if details is None:
                _no_details.add(tmdb_id, RETRY_SOON_SECONDS)
        except httpx.HTTPStatusError:
            details = None
            _no_details.add(tmdb_id, GONE_SECONDS)
        if details is not None and not _save(db, lambda: catalog.save_details(db, details)):
            _no_details.add(tmdb_id, RETRY_SOON_SECONDS)
        db.expire_all()
    return db.get(Movie, movie_id)
