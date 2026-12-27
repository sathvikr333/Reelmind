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
from sqlalchemy import select, text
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
# Searching saves films, and anyone may search. Both limits keep a script from
# filling a small database: so many new searches a day, and a full catalogue
# simply stops growing (what is in it is still found).
SEARCHES_A_DAY = ratelimit.Limit("tmdb:searches", 3000, 24 * 60 * 60)
# One address can't use up the whole day for the others.
SEARCHES_PER_IP = ratelimit.Limit("tmdb:searches:ip", 300, 24 * 60 * 60)
# Opening an actor's filmography saves up to 20 films a page: the same two limits.
PERSON_PAGES_A_DAY = ratelimit.Limit("tmdb:person-pages", 1000, 24 * 60 * 60)
PERSON_PAGES_PER_IP = ratelimit.Limit("tmdb:person-pages:ip", 200, 24 * 60 * 60)
MAX_FILMS = 150_000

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


def within_budget(
    db: Session, ip: str, everyone: ratelimit.Limit | None = None, per_ip: ratelimit.Limit | None = None
) -> bool:
    everyone, per_ip = everyone or EVERYONE, per_ip or PER_IP
    allowed = ratelimit.hit(db, per_ip, ip) <= per_ip.max_hits
    # A visitor already over their own limit must not use up everyone's.
    allowed = allowed and ratelimit.hit(db, everyone, "total") <= everyone.max_hits
    db.commit()  # also gives the connection back before the network call
    return allowed


def call(what: str, request):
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


def _room_for_more(db: Session, ip: str, per_ip: ratelimit.Limit, a_day: ratelimit.Limit) -> bool:
    # Postgres's own estimate: counting a large table takes far longer.
    films = db.scalar(text("SELECT reltuples FROM pg_class WHERE oid = 'public.movies'::regclass"))
    room = (
        films < MAX_FILMS
        and ratelimit.count(db, per_ip, ip) < per_ip.max_hits
        and ratelimit.count(db, a_day, "total") < a_day.max_hits
    )
    db.commit()  # gives the connection back
    return room


def fill_from_search(db: Session, tmdb: TMDBClient | None, q: str, ip: str) -> None:
    """Ask TMDB about a search we haven't seen lately, and save the films it
    finds, so the database query that follows can return them."""
    key = " ".join(q.lower().split())
    if tmdb is None or len(key) < MIN_QUERY or key in _searched or breaker.is_open:
        return
    # In this order: a search that won't happen must not use up the hourly
    # budget, which film details and watch providers share.
    if not _room_for_more(db, ip, SEARCHES_PER_IP, SEARCHES_A_DAY) or not within_budget(db, ip):
        return
    ratelimit.hit(db, SEARCHES_PER_IP, ip)
    ratelimit.hit(db, SEARCHES_A_DAY, "total")
    db.commit()
    try:
        results = call("search", lambda: tmdb.search(q))
    except httpx.HTTPStatusError:
        results = None
    saved = results is not None and _save(db, lambda: catalog.save_summaries(db, results))
    _searched.add(key, SEARCH_OK_SECONDS if saved else RETRY_SOON_SECONDS)


def _ours(db: Session, tmdb_ids: list[int]) -> dict[int, Movie]:
    return {movie.tmdb_id: movie for movie in db.scalars(select(Movie).where(Movie.tmdb_id.in_(tmdb_ids)))}


def fill_from_person(db: Session, films: list[dict], ip: str) -> dict[int, Movie]:
    """{TMDB id: our film} for one page of a filmography, saving the films we
    don't have yet. Makes no TMDB call. Over the limits, a film is just absent."""
    tmdb_ids = [film["id"] for film in films]
    ours = _ours(db, tmdb_ids)
    # Only the missing ones: our row may hold fuller data than a credit does.
    missing = [film for film in films if film["id"] not in ours]
    if not missing:
        return ours
    if not _room_for_more(db, ip, PERSON_PAGES_PER_IP, PERSON_PAGES_A_DAY):
        # Read again in one go: that commit made SQLAlchemy forget the films,
        # and it would otherwise reload them one by one.
        return _ours(db, tmdb_ids)
    ratelimit.hit(db, PERSON_PAGES_PER_IP, ip)
    ratelimit.hit(db, PERSON_PAGES_A_DAY, "total")
    db.commit()
    _save(db, lambda: catalog.save_summaries(db, missing))
    return _ours(db, tmdb_ids)


def load_details(db: Session, tmdb: TMDBClient | None, movie: Movie, ip: str, on_details=None) -> Movie:
    """A film saved from a search has no cast, runtime or trailer yet:
    fetch them once, the first time someone opens it. `on_details` receives
    TMDB's answer, for a caller with another use for it."""
    if movie.details_fetched_at is not None or tmdb is None:
        return movie
    movie_id, tmdb_id = movie.id, movie.tmdb_id
    if tmdb_id not in _no_details and not breaker.is_open and within_budget(db, ip):
        # From here until _save, this request holds no connection.
        try:
            details = call("details", lambda: tmdb.details(tmdb_id))
            if details is None:
                _no_details.add(tmdb_id, RETRY_SOON_SECONDS)
        except httpx.HTTPStatusError:
            details = None
            _no_details.add(tmdb_id, GONE_SECONDS)
        if details is not None and not _save(db, lambda: catalog.save_details(db, details)):
            _no_details.add(tmdb_id, RETRY_SOON_SECONDS)
        if details is not None and on_details is not None:
            on_details(details)
        db.expire_all()
    return db.get(Movie, movie_id)
