"""Talking to TMDB (The Movie Database), shared by the API and the scripts.

Only this module knows TMDB's URLs, auth and retry rules. The API uses it to
find films we don't have yet (search fallback, details on first view); the
seed script uses it to bulk-load popular films. See app/catalog.py for how
TMDB's JSON is saved into our tables.
"""

import json
import logging
import time

import httpx

from app.breaker import read_body
from app.config import settings

TMDB_API = "https://api.themoviedb.org/3"
MAX_BYTES = 10 * 1024 * 1024  # a long filmography is well under 1 MB
log = logging.getLogger("reelmind.tmdb")


def retry_after(response: httpx.Response) -> float:
    """Seconds TMDB asks us to wait. Retry-After may also be an HTTP date
    instead of a number; then we just wait the default."""
    try:
        seconds = float(response.headers.get("Retry-After", 2))
    except ValueError:
        return 2
    return seconds if 0 <= seconds < float("inf") else 2  # not negative, inf or nan


class TMDBClient:
    """A thin wrapper around one httpx.Client (connections are reused).

    `retries` differs by caller: the seed script can wait (5 tries, up to
    8s apart); an API request has a user waiting, so it gives up quickly and
    serves what we already have.
    """

    def __init__(self, token: str, *, retries: int = 5, timeout: float = 20, max_wait: float = 60) -> None:
        self.retries = retries
        # Never sleep longer than this, whatever Retry-After says: the server
        # on the other end must not decide how long our thread is blocked.
        self.max_wait = max_wait
        # For a whole attempt. `timeout` alone is per read, so an answer
        # trickling in would never run into it.
        self.deadline = timeout * 2
        # The token goes in a header, never in the URL (URLs end up in logs).
        self._http = httpx.Client(
            base_url=TMDB_API,
            # Only gzip: read_body() unpacks it itself.
            headers={"Authorization": f"Bearer {token}", "Accept-Encoding": "gzip"},
            timeout=timeout,
        )

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> "TMDBClient":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def get_json(self, path: str, **params) -> dict:
        """GET with retries. Every failure ends as an httpx.HTTPError
        (TransportError, HTTPStatusError, or DecodingError for an answer that is
        too big or not JSON), so callers catch that one type."""
        for attempt in range(self.retries):
            last = attempt == self.retries - 1
            try:
                return self._get_once(path, params)
            except httpx.HTTPStatusError as error:
                last_error = error
                status = error.response.status_code
                # Only 429 and 5xx can succeed on a retry. Others (404 = film
                # removed, 401 = bad token) would fail the same way every time.
                if last or not (status == 429 or status >= 500):
                    raise
                wait = retry_after(error.response) if status == 429 else 2**attempt
            except httpx.TransportError as error:
                last_error = error
                if last:
                    raise
                wait = 2**attempt  # back off: 1s, 2s, 4s, 8s
                # Say so: silent retries made a slow run impossible to explain.
                log.warning("retry %s in %ss (%s)", path, wait, type(error).__name__)
            if wait > self.max_wait:
                # Waiting less than asked would only fail again: give up now.
                raise last_error
            time.sleep(wait)
        raise AssertionError("unreachable: the last attempt returns or raises")

    def _get_once(self, path: str, params: dict):
        deadline = time.monotonic() + self.deadline
        with self._http.stream("GET", path, params=params) as response:
            response.raise_for_status()  # 4xx/5xx -> HTTPStatusError
            body = read_body(response, deadline, MAX_BYTES)
        try:
            return json.loads(body)
        except ValueError as error:
            raise httpx.DecodingError("TMDB's answer isn't JSON") from error

    # --- the endpoints we use -------------------------------------------

    def genres(self) -> list[dict]:
        """[{"id": 28, "name": "Action"}, ...]"""
        return self.get_json("/genre/movie/list")["genres"]

    def popular(self, page: int) -> list[dict]:
        """One page (20) of film summaries, most popular first."""
        return self.get_json("/movie/popular", page=page)["results"]

    def search(self, query: str, page: int = 1) -> list[dict]:
        """Film summaries matching `query`, best match first (adult excluded)."""
        return self.get_json("/search/movie", query=query, page=page, include_adult="false")["results"]

    def details(self, tmdb_id: int) -> dict:
        """One film in full. append_to_response puts credits (cast, director)
        and videos (trailer) in the same response: still one request."""
        return self.get_json(f"/movie/{tmdb_id}", append_to_response="credits,videos")

    def watch_providers(self, tmdb_id: int) -> dict:
        """Where to watch one film: {"IN": {"link": ..., "flatrate": [...]}, ...}."""
        return self.get_json(f"/movie/{tmdb_id}/watch/providers")["results"]

    def movie_credits(self, tmdb_id: int) -> dict:
        """Who is in one film: {"cast": [...], "crew": [...]}."""
        return self.get_json(f"/movie/{tmdb_id}/credits")

    def person(self, person_id: int) -> dict:
        """One person and, in the same response, every film they are in."""
        return self.get_json(f"/person/{person_id}", append_to_response="movie_credits")


# --- the API's shared client ------------------------------------------------

_api_client: TMDBClient | None = None


def get_tmdb() -> TMDBClient | None:
    """FastAPI dependency: the API's TMDB client, or None when no token is
    configured (then the API simply serves what is in the database).

    Routes receive it through Depends(get_tmdb), so tests can swap in a fake
    with app.dependency_overrides and never touch the network."""
    global _api_client
    if not settings.tmdb_read_token:
        return None
    if _api_client is None:
        # A user is waiting: 2 tries, 4s timeout, at most 1s between them,
        # then serve what we have.
        _api_client = TMDBClient(settings.tmdb_read_token, retries=2, timeout=4, max_wait=1)
    return _api_client
