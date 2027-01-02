"""Talking to Wikidata: two read-only questions of its Action API.

Only this module knows Wikidata's URL and request shapes. What the answers
mean, and how much of them we believe, is in app/watch_links.py.
"""

import json
import time

import httpx

from app.breaker import read_body
from app.config import settings

WIKIDATA_API = "https://www.wikidata.org/w/api.php"
MAX_BYTES = 5 * 1024 * 1024  # a much-described film is well under 1 MB


class WikidataClient:
    """One httpx.Client (connections are reused). A visitor is waiting and the
    links are only a bonus: short timeout, no retries."""

    def __init__(self, user_agent: str, *, timeout: float = 2.5, transport: httpx.BaseTransport | None = None) -> None:
        self._timeout = timeout
        self._http = httpx.Client(
            headers={"User-Agent": user_agent, "Accept-Encoding": "gzip"},
            timeout=timeout,
            # The API doesn't redirect: never go wherever an answer points.
            follow_redirects=False,
            transport=transport,
        )

    def close(self) -> None:
        self._http.close()

    def _get(self, **params):
        # httpx's timeout is per read: read_body() adds the limit for the whole.
        deadline = time.monotonic() + self._timeout
        with self._http.stream("GET", WIKIDATA_API, params={**params, "format": "json"}) as response:
            response.raise_for_status()  # 3xx, 4xx and 5xx all raise
            body = read_body(response, deadline, MAX_BYTES)
        return json.loads(body)

    def search(self, tmdb_id: int) -> dict:
        """The items whose "TMDB movie ID" (P4947) is this one. Two are enough
        to know that the answer isn't unique."""
        return self._get(
            action="query", list="search", srsearch=f"haswbstatement:P4947={int(tmdb_id)}", srlimit=2, srnamespace=0
        )

    def entity(self, qid: str) -> dict:
        """Everything Wikidata states about one item."""
        return self._get(action="wbgetentities", ids=qid, props="claims")


_client: WikidataClient | None = None


def get_wikidata() -> WikidataClient | None:
    """FastAPI dependency: the API's shared client. Tests replace it with a
    fake. None when nobody set the contact Wikidata asks for (config.py):
    then there are no exact links."""
    global _client
    if not settings.wikidata_user_agent:
        return None
    if _client is None:
        _client = WikidataClient(settings.wikidata_user_agent)
    return _client
