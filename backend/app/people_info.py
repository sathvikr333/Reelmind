"""Actors: a film's cast with photos, and one person's page, from TMDB.

(app/people.py is about ReelMind's members; this is about people in films.)

A person's details and every film they acted in come from ONE TMDB call. Both
that and each film's cast are kept in memory only: TMDB is the source, one
call answers many visitors, and nothing in our tables refers to an actor.

TMDB's data is checked once, when it arrives: only what passes is cached.
"""

import json
import math
import re
import time
import zlib
from datetime import date

import httpx
from sqlalchemy.orm import Session

from app import catalog, catalog_fill, ratelimit
from app.cache import TTLCache
from app.schemas import clean_name
from app.tmdb import TMDBClient

MAX_CAST = 12
MAX_CREDITS = 2000
MAX_TEXT = 200  # a name, a title, a place, the characters
MAX_LONG_TEXT = 10_000  # a biography or a plot
MAX_ID = 2**31
IMAGE = re.compile(r"/[A-Za-z0-9_-]{1,100}\.(png|jpg|svg)")

FRESH_SECONDS = 24 * 60 * 60  # after this, ask TMDB again
KEEP_SECONDS = 7 * 24 * 60 * 60  # until this, an old answer beats no answer
# Bounds on memory. A long filmography is about 50 KB once compressed.
MAX_FILMS = 2000
MAX_PEOPLE = 200
MAX_BLOB_BYTES = 256 * 1024

# Apart from the budget for searches and film details, and from each other:
# someone going through a thousand films must not empty the actor pages.
# One address gets at most a third of the smaller pot.
PER_IP = ratelimit.Limit("tmdb:people:ip", 200, 60 * 60)
EVERYONE_CAST = ratelimit.Limit("tmdb:cast", 1200, 60 * 60)
EVERYONE_PEOPLE = ratelimit.Limit("tmdb:people", 600, 60 * 60)

clock = time.monotonic  # tests replace it to move time forward
_casts = TTLCache(MAX_FILMS, clock=lambda: clock())
_people = TTLCache(MAX_PEOPLE, clock=lambda: clock())
# Ids TMDB has nobody for. Apart, so that guessing ids can't push real people out.
_nobody = TTLCache(5000, clock=lambda: clock())


def reset() -> None:
    """Forget everything (tests start from a clean state)."""
    _casts.clear()
    _people.clear()
    _nobody.clear()


# ---------- checking TMDB's answer ----------


def _text(value, limit: int = MAX_TEXT) -> str | None:
    """One line of visible text, or None."""
    if not isinstance(value, str):
        return None
    # Lone surrogates (half a character) can't be sent as JSON: drop them first.
    return clean_name(value.encode("utf-8", "ignore").decode())[:limit].strip() or None


def _paragraphs(value) -> str | None:
    """Like _text, but keeps the line breaks (at most one empty line)."""
    if not isinstance(value, str):
        return None
    lines = "\n".join(_text(line, MAX_LONG_TEXT) or "" for line in value.splitlines())
    return re.sub(r"\n{3,}", "\n\n", lines)[:MAX_LONG_TEXT].strip() or None


def _id(value) -> int | None:
    # type() is int, not isinstance: True is an int to Python.
    return value if type(value) is int and 0 < value < MAX_ID else None


def _image(value) -> str | None:
    return value if isinstance(value, str) and IMAGE.fullmatch(value) else None


def _date(value) -> str | None:
    parsed = catalog.parse_date(value) if isinstance(value, str) else None
    return parsed.isoformat() if parsed else None


def _number(value, top: float) -> float | None:
    ok = type(value) in (int, float) and math.isfinite(value) and 0 <= value <= top
    return value if ok else None


def _join(first: str | None, second: str | None) -> str | None:
    """Two roles in one film: "Jekyll / Hyde"."""
    roles = [first] if first else []
    if second and second not in (first or "").split(" / "):
        roles.append(second)
    return " / ".join(roles)[:MAX_TEXT].strip() or None


def _entries(value) -> list[dict]:
    if not isinstance(value, list):
        raise TypeError("credits: cast is not a list")
    return [entry for entry in value if isinstance(entry, dict)]


def parse_cast(credits) -> list[dict]:
    """TMDB's credits -> the top-billed actors, each once. A wrong top level
    raises (that is a failed call); a bad entry is just left out."""

    def billing(entry: dict) -> int:
        order = entry.get("order")
        return order if type(order) is int else MAX_ID

    people: dict[int, dict] = {}
    for entry in sorted(_entries(credits["cast"]), key=billing):
        person_id, name = _id(entry.get("id")), _text(entry.get("name"))
        if person_id is None or name is None or entry.get("adult") is True:
            continue
        character = _text(entry.get("character"))
        if person_id in people:
            people[person_id]["character"] = _join(people[person_id]["character"], character)
        else:
            people[person_id] = {
                "person_id": person_id,
                "name": name,
                "character": character,
                "profile_path": _image(entry.get("profile_path")),
            }
    return list(people.values())[:MAX_CAST]


def _film(entry: dict) -> dict | None:
    """One credit, still in TMDB's shape so catalog.save_summaries can save it."""
    tmdb_id, title = _id(entry.get("id")), _text(entry.get("title"))
    if tmdb_id is None or title is None or entry.get("adult") is True:
        return None
    genre_ids = entry.get("genre_ids")
    return {
        "id": tmdb_id,
        "title": title,
        "character": _text(entry.get("character")),
        "overview": _paragraphs(entry.get("overview")),
        "release_date": _date(entry.get("release_date")),
        "poster_path": _image(entry.get("poster_path")),
        "backdrop_path": _image(entry.get("backdrop_path")),
        "popularity": _number(entry.get("popularity"), 1e6),
        "vote_average": _number(entry.get("vote_average"), 10),
        "vote_count": _id(entry.get("vote_count")) or 0,
        "genre_ids": [g for g in genre_ids if _id(g)] if isinstance(genre_ids, list) else [],
    }


def sort_key(film: dict) -> tuple[date, int]:
    """Films without a date count as the oldest, so they come last."""
    return catalog.parse_date(film["release_date"]) or date.min, film["id"]


def parse_person(data) -> dict | None:
    """TMDB's person with movie_credits -> what we keep; None if we don't show
    this person. `films`: every film they acted in once, newest first."""
    person_id, name = _id(data["id"]), _text(data["name"])
    if person_id is None or name is None or data.get("adult") is True:
        return None
    films: dict[int, dict] = {}
    for film in filter(None, map(_film, _entries(data["movie_credits"]["cast"]))):
        known = films.setdefault(film["id"], film)
        if known is not film:
            known["character"] = _join(known["character"], film["character"])
    return {
        "id": person_id,
        "name": name,
        "known_for": _text(data.get("known_for_department")),
        "biography": _paragraphs(data.get("biography")),
        "birthday": _date(data.get("birthday")),
        "deathday": _date(data.get("deathday")),
        "place_of_birth": _text(data.get("place_of_birth")),
        "profile_path": _image(data.get("profile_path")),
        "films": sorted(films.values(), key=sort_key, reverse=True)[:MAX_CREDITS],
    }


# ---------- the caches ----------


def _store(cache: TTLCache, key: int, value) -> None:
    blob = zlib.compress(json.dumps(value, separators=(",", ":")).encode())
    if len(blob) <= MAX_BLOB_BYTES:
        cache.set(key, (clock(), blob), KEEP_SECONDS)


def _load(blob: bytes):
    return json.loads(zlib.decompress(blob))


def _cached_or_ask(db: Session, tmdb: TMDBClient | None, cache: TTLCache, key: int, ip: str, everyone, request, gone):
    """(True, value), or (False, None) when TMDB can't be asked and we have
    nothing saved. `gone` is the value when TMDB answers 404.

    The budget check commits, which frees the database connection before the
    (slow) TMDB call."""
    saved = cache.get(key)
    if saved is not None and clock() - saved[0] < FRESH_SECONDS:
        return True, _load(saved[1])  # costs no budget
    if (
        tmdb is not None
        and not catalog_fill.breaker.is_open
        and catalog_fill.within_budget(db, ip, everyone, per_ip=PER_IP)
        and catalog_fill.breaker.allow()
    ):
        try:
            # The answer is wrapped: None from call() means "failed", while a
            # value of None means "we don't show this person".
            answer = catalog_fill.call("people", lambda: [request()])
        except httpx.HTTPStatusError:  # call() re-raises only 404
            answer = [gone]
        if answer is not None:
            if answer[0] is not None:
                _store(cache, key, answer[0])
            return True, answer[0]
    return (False, None) if saved is None else (True, _load(saved[1]))


def remember_cast(details: dict) -> None:
    """A film's details already contain its credits: keep them, so the cast
    of a film opened for the first time costs no second call."""
    try:
        _store(_casts, details["id"], parse_cast(details["credits"]))
    except (KeyError, TypeError, ValueError, AttributeError):
        return  # not usable: the cast route will ask TMDB itself


def cast_of(db: Session, tmdb: TMDBClient | None, tmdb_id: int, ip: str) -> list[dict] | None:
    """The film's main cast, [] if TMDB lists nobody, None if we can't tell."""
    known, cast = _cached_or_ask(
        db, tmdb, _casts, tmdb_id, ip, EVERYONE_CAST, lambda: parse_cast(tmdb.movie_credits(tmdb_id)), gone=[]
    )
    return cast if known else None


def person(db: Session, tmdb: TMDBClient | None, person_id: int, ip: str) -> tuple[bool, dict | None]:
    """(False, None): can't tell now. (True, None): no such person."""
    if person_id in _nobody:
        return True, None
    known, found = _cached_or_ask(
        db, tmdb, _people, person_id, ip, EVERYONE_PEOPLE, lambda: parse_person(tmdb.person(person_id)), gone=None
    )
    if known and found is None:
        _nobody.add(person_id, FRESH_SECONDS)
    return known, found
