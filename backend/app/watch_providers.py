"""Where a film can be watched (streaming, rent, buy), per country, from TMDB.

TMDB answers for every country at once, so one call per film serves all
visitors. The answer is kept in memory only: availability changes often, and
it doesn't need a table.

TMDB's data is checked once, when it arrives: only what passes is cached, so
nothing odd (a link to another site, an invisible character) reaches a page.
"""

import json
import re
import time
import zlib
from urllib.parse import urlsplit

import httpx
from sqlalchemy.orm import Session

from app import catalog_fill, ratelimit
from app.cache import TTLCache
from app.schemas import clean_name
from app.tmdb import TMDBClient

# Our name for a group -> TMDB's ("flatrate" = included in a subscription).
GROUPS = {"stream": "flatrate", "free": "free", "ads": "ads", "rent": "rent", "buy": "buy"}
MAX_PER_GROUP = 30
MAX_NAME = 80
MAX_LINK = 300
LINK_HOSTS = {"www.themoviedb.org", "themoviedb.org"}
LOGO = re.compile(r"/[A-Za-z0-9_-]{1,100}\.(png|jpg|svg)")
REGION = re.compile(r"[A-Z]{2}")

FRESH_SECONDS = 12 * 60 * 60  # after this, ask TMDB again
KEEP_SECONDS = 48 * 60 * 60  # until this, an old answer beats no answer
# Bounds on memory: this many films, none bigger than this once compressed.
MAX_FILMS = 1000
MAX_BLOB_BYTES = 32 * 1024
# Apart from the budget for searches and film details: going through more films
# than the cache holds would otherwise use that up for everyone.
EVERYONE = ratelimit.Limit("tmdb:providers", 600, 60 * 60)

clock = time.monotonic  # tests replace it to move time forward
# The lambda looks `clock` up on every use, so replacing it works.
_cache = TTLCache(MAX_FILMS, clock=lambda: clock())


def reset() -> None:
    """Forget everything (tests start from a clean state)."""
    _cache.clear()


# ---------- checking TMDB's answer ----------


def _link(value) -> str | None:
    """Only a plain https link to a film page on TMDB; anything else is dropped."""
    # isprintable/space: urlsplit silently removes tabs and line breaks, so
    # check the text itself, which is what would be sent to the browser.
    if not isinstance(value, str) or len(value) > MAX_LINK or not value.isprintable() or " " in value:
        return None
    try:
        parts = urlsplit(value)
    except ValueError:  # e.g. a broken [IPv6] host
        return None
    # netloc (not hostname) must match exactly: that refuses user@ and :port.
    ok = parts.scheme == "https" and parts.netloc in LINK_HOSTS and parts.path.startswith("/movie/")
    return value if ok else None


def _provider(entry) -> tuple[tuple, dict] | None:
    """(sort key, provider), or None if the entry is unusable."""
    if not isinstance(entry, dict):
        return None
    provider_id, name, logo = entry.get("provider_id"), entry.get("provider_name"), entry.get("logo_path")
    # type() is int, not isinstance: True is an int to Python.
    if type(provider_id) is not int or not 0 < provider_id < 2**31 or not isinstance(name, str):
        return None
    # Lone surrogates (half a character) can't be sent as JSON: drop them first.
    name = clean_name(name.encode("utf-8", "ignore").decode())
    if not 0 < len(name) <= MAX_NAME:
        return None
    priority = entry.get("display_priority")
    order = (0, priority, provider_id) if type(priority) is int else (1, 0, provider_id)
    logo = logo if isinstance(logo, str) and LOGO.fullmatch(logo) else None
    return order, {"id": provider_id, "name": name, "logo_path": logo}


def _group(entries) -> list[dict]:
    """Best first, each provider once, at most MAX_PER_GROUP."""
    if not isinstance(entries, list):
        return []
    valid = sorted(filter(None, map(_provider, entries)), key=lambda pair: pair[0])
    unique: dict[int, dict] = {}
    for _, provider in valid:
        unique.setdefault(provider["id"], provider)
    return list(unique.values())[:MAX_PER_GROUP]


def parse(results) -> dict[str, dict]:
    """TMDB's {"IN": {...}, ...} with only the parts we trust. A wrong top level
    raises (that is a failed call); a bad entry inside is just left out."""
    if not isinstance(results, dict):
        raise TypeError("watch providers: results is not an object")
    regions = {}
    for code, data in results.items():
        if not REGION.fullmatch(code) or not isinstance(data, dict):
            continue
        groups = {ours: _group(data.get(theirs)) for ours, theirs in GROUPS.items()}
        if any(groups.values()):
            regions[code] = {"link": _link(data.get("link")), **groups}
    return regions


# ---------- the cache ----------


def _store(tmdb_id: int, regions: dict) -> None:
    # Compressed: the same few providers repeat across ~130 countries.
    blob = zlib.compress(json.dumps(regions, separators=(",", ":")).encode())
    if len(blob) <= MAX_BLOB_BYTES:
        _cache.set(tmdb_id, (clock(), blob), KEEP_SECONDS)


def _load(blob: bytes) -> dict:
    return json.loads(zlib.decompress(blob))


def _fetch(tmdb: TMDBClient, tmdb_id: int) -> dict | None:
    """Ask TMDB; None if it failed."""
    try:
        # parse() runs inside call(), so a wrong shape counts against the breaker.
        return catalog_fill.call("watch providers", lambda: parse(tmdb.watch_providers(tmdb_id)))
    except httpx.HTTPStatusError:  # call() re-raises only 404: no such film
        return {}


def regions_for(db: Session, tmdb: TMDBClient | None, tmdb_id: int, ip: str) -> dict | None:
    """Every region's providers for one film, or None when TMDB can't be asked
    and we have nothing saved.

    The budget check commits, which frees the connection before the (slow) TMDB
    call: anything loaded through `db` is expired by it."""
    cached = _cache.get(tmdb_id)
    if cached is not None and clock() - cached[0] < FRESH_SECONDS:
        return _load(cached[1])  # costs no budget
    breaker = catalog_fill.breaker
    may_ask = tmdb is not None and not breaker.is_open and catalog_fill.within_budget(db, ip, EVERYONE)
    if may_ask and breaker.allow():
        regions = _fetch(tmdb, tmdb_id)
        if regions is not None:
            _store(tmdb_id, regions)
            return regions
    return None if cached is None else _load(cached[1])


def for_region(regions: dict, code: str) -> dict:
    """The API's answer for one country."""
    empty = {"link": None, **{group: [] for group in GROUPS}}
    return {"region": code, **regions.get(code, empty), "regions": sorted(regions)}
