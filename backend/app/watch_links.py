"""Links from a "where to watch" answer to the services themselves.

TMDB names the services but gives no address on them. Wikidata lists films'
official ids on several services, so for those we link the film's own page
("film"). Without an id we link the service's search for the title ("search").

Anyone can edit Wikidata: an id must match its pattern exactly, and addresses
are only ever built from the templates below.

Ids are cached in memory per film. A lookup that fails only costs the exact
links: the answer is still served.
"""

import logging
import re
import time
from urllib.parse import quote

import httpx
from sqlalchemy.orm import Session

from app import catalog_fill, ratelimit
from app.cache import TTLCache
from app.tracing import span
from app.watch_providers import GROUPS
from app.wikidata import WikidataClient

log = logging.getLogger("reelmind.watch_links")

FOUND_SECONDS = 7 * 24 * 60 * 60  # these ids hardly ever change
NOTHING_SECONDS = 24 * 60 * 60  # someone may add them
RETRY_SOON_SECONDS = 5 * 60  # Wikidata failed
MAX_FILMS = 5000

# One lookup is two requests. Apart from TMDB's budgets, and one address gets
# at most a third of the total.
PER_IP = ratelimit.Limit("wikidata:ip", 200, 60 * 60)
EVERYONE = ratelimit.Limit("wikidata:all", 600, 60 * 60)

# ---------- which service is which ----------

# TMDB's provider ids. Never the name: anything could be called "Netflix".
SERVICES = {
    **dict.fromkeys((8, 175, 1796), "netflix"),
    **dict.fromkeys((9, 10, 119, 613, 2100), "prime"),
    **dict.fromkeys((2, 350), "apple"),
    2336: "jiohotstar",
    11: "mubi",
    192: "youtube",
    3: "google_play",
    315: "hoichoi",
}
# The one exception: a "channel" is watched inside the service that sells it,
# and there are too many to list by id.
CHANNEL_SUFFIXES = {" amazon channel": "prime", " apple tv channel": "apple"}

# Wikidata property -> what a real id looks like.
ID_PATTERNS = {
    prop: re.compile(pattern, re.ASCII)
    for prop, pattern in {
        "P1874": r"\d{6,8}",  # Netflix
        "P14440": r"[0-9A-Z]{20,30}",  # Prime Video
        "P8055": r"B[0-9A-Z]{9}",  # Amazon.com (ASIN)
        "P9586": r"umc\.cmc\.[a-z0-9]{20,30}",  # Apple TV
        "P11049": r"\d{6,12}",  # JioHotstar
    }.items()
}

# Service -> [(property, address, the only region it works in or None)], best first.
FILM_PAGES = {
    "netflix": [("P1874", "https://www.netflix.com/title/{id}", None)],
    "prime": [
        ("P14440", "https://www.primevideo.com/detail/{id}", None),
        ("P8055", "https://www.amazon.com/gp/video/detail/{id}", "US"),
    ],
    "apple": [("P9586", "https://tv.apple.com/{region}/movie/{id}", None)],
    "jiohotstar": [("P11049", "https://www.hotstar.com/in/{id}", "IN")],
}
# Google Play's and YouTube's Wikidata ids are deliberately unused: YouTube's
# (P1651) is often a trailer, and Play's old film pages are gone.
# Other services (ZEE5, SonyLIV, Disney+, Hulu, HBO Max ...) get no link: we
# could not verify an address that works for them.
SEARCH_PAGES = {
    "netflix": "https://www.netflix.com/search?q={title}",
    "prime": "https://www.primevideo.com/search?phrase={title}",
    "apple": "https://tv.apple.com/{region}/search?term={title}",
    "mubi": "https://mubi.com/en/search/films?query={title}",
    "youtube": "https://www.youtube.com/results?search_query={title}",
    "google_play": "https://play.google.com/store/search?q={title}&c=movies",
    "hoichoi": "https://www.hoichoi.tv/search?q={title}",
}


def _service(provider: dict) -> str | None:
    if provider["id"] in SERVICES:
        return SERVICES[provider["id"]]
    name = provider["name"].lower()
    return next((service for suffix, service in CHANNEL_SUFFIXES.items() if name.endswith(suffix)), None)


def _film_pages(service: str | None, region: str) -> list[tuple[str, str]]:
    """(property, address) pairs that can work for this service in this region."""
    return [(prop, url) for prop, url, only in FILM_PAGES.get(service, []) if only in (None, region)]


# ---------- the lookup ----------

clock = time.monotonic  # tests replace it to move time forward
_cache = TTLCache(MAX_FILMS, clock=lambda: clock())  # TMDB id -> {property: id}
# Its own breaker: Wikidata failing must not stop TMDB (film search) too.
breaker = catalog_fill.Breaker(name="Wikidata")


def reset_cache() -> None:
    _cache.clear()


def reset() -> None:
    """Forget everything (tests start from a clean state)."""
    reset_cache()
    breaker.reset()


def _values(claims: dict, prop: str) -> list:
    """The values one property currently has, preferred ones first."""
    found = {"preferred": [], "normal": []}  # "deprecated" (= wrong) is dropped
    for claim in claims.get(prop, []):
        try:
            if "P582" in claim.get("qualifiers", {}):  # "end time": no longer true
                continue
            found[claim["rank"]].append(claim["mainsnak"]["datavalue"]["value"])
        except (AttributeError, KeyError, TypeError):
            continue  # one odd statement doesn't spoil the others
    return found["preferred"] + found["normal"]


def _look_up(wikidata: WikidataClient, tmdb_id: int) -> dict[str, str]:
    """Ask Wikidata. {} when it has nothing we can be sure of; a wrong shape raises."""
    hits = wikidata.search(tmdb_id)["query"]["search"]
    if len(hits) != 1:  # none, or two items claim the same film
        return {}
    qid = hits[0]["title"]
    if not isinstance(qid, str) or not re.fullmatch(r"Q[0-9]{1,12}", qid):
        return {}
    claims = wikidata.entity(qid)["entities"][qid].get("claims") or {}
    if not isinstance(claims, dict):
        raise TypeError("claims is not an object")
    # The search index can lag behind the item itself.
    if str(tmdb_id) not in _values(claims, "P4947"):
        return {}
    ids = {}
    for prop, pattern in ID_PATTERNS.items():
        valid = (v for v in _values(claims, prop) if isinstance(v, str) and pattern.fullmatch(v))
        if value := next(valid, None):
            ids[prop] = value
    return ids


def _ids(db: Session, wikidata: WikidataClient | None, tmdb_id: int, ip: str) -> dict[str, str]:
    """This film's ids on the services; {} if unknown. A call to Wikidata is
    preceded by the budget's commit, so no database connection is held."""
    cached = _cache.get(tmdb_id)
    if cached is not None:
        return cached
    if wikidata is None or breaker.is_open or not catalog_fill.within_budget(db, ip, EVERYONE, PER_IP):
        return {}
    if not breaker.allow():  # someone else is trying whether Wikidata is back
        return {}
    try:
        with span("Wikidata links"):
            ids = _look_up(wikidata, tmdb_id)
    except (
        httpx.HTTPError,
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
        RecursionError,  # absurdly nested JSON
    ) as error:
        breaker.failure()
        # The status tells the operator what to fix: 403 = see WIKIDATA_USER_AGENT.
        status = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else ""
        log.warning("Wikidata lookup failed: %s %s", type(error).__name__, status)
        _cache.set(tmdb_id, {}, RETRY_SOON_SECONDS)
        return {}
    breaker.success()
    _cache.set(tmdb_id, ids, FOUND_SECONDS if ids else NOTHING_SECONDS)
    return ids


# ---------- the links ----------


def _link(service: str | None, ids: dict, region: str, title: str) -> tuple[str | None, str | None]:
    """(url, url_kind) for one service."""
    where = region.lower()
    for prop, url in _film_pages(service, region):
        if prop in ids:
            return url.format(id=quote(ids[prop], safe=""), region=where), "film"
    if service in SEARCH_PAGES:
        return SEARCH_PAGES[service].format(title=quote(title, safe=""), region=where), "search"
    return None, None


def add_links(
    db: Session,
    wikidata: WikidataClient | None,
    answer: dict,
    title: str,
    tmdb_id: int,
    ip: str,
) -> dict:
    """watch_providers.for_region's answer with `url` and `url_kind` on every
    provider. Returns a new dict: the one passed in may be shared."""
    region = answer["region"]
    groups = {key: value for key, value in answer.items() if key in GROUPS}
    services = {p["id"]: _service(p) for providers in groups.values() for p in providers}
    # Only ask when some provider here could use what we'd learn.
    wanted = any(_film_pages(service, region) for service in services.values())
    ids = _ids(db, wikidata, tmdb_id, ip) if wanted else {}

    def linked(provider: dict) -> dict:
        url, kind = _link(services[provider["id"]], ids, region, title)
        return {**provider, "url": url, "url_kind": kind}

    return {**answer, **{key: [linked(p) for p in providers] for key, providers in groups.items()}}
