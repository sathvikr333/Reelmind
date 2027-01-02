"""GET /movies/{id}/providers: where a film can be watched, per country.

TMDB is always FakeTMDB or a mock transport here: no network.
"""

import httpx
import pytest
from fastapi.testclient import TestClient

from app import catalog_fill, ratelimit, watch_links, watch_providers
from app.cache import TTLCache
from app.database import get_db
from app.main import app
from app.tmdb import get_tmdb
from app.wikidata import get_wikidata
from tests.conftest import FakeTMDB
from tests.test_movies import add_movie
from tests.test_tmdb_client import OK, make_client, pooled  # noqa: F401  (pooled is a fixture)

TMDB_ID = 27205
LINK = "https://www.themoviedb.org/movie/27205-inception/watch?locale=IN"
HOUR = 60 * 60
GROUPS = ("stream", "free", "ads", "rent", "buy")


def provider(provider_id, name, priority=1, logo="/x.png"):
    return {"provider_id": provider_id, "provider_name": name, "display_priority": priority, "logo_path": logo}


NETFLIX = provider(8, "Netflix")


def region(link=LINK, **groups):
    return {"link": link, **groups}


@pytest.fixture
def tmdb():
    return FakeTMDB(
        providers_by_id={
            TMDB_ID: {
                "US": region(link=LINK.replace("IN", "US"), rent=[provider(2, "Apple TV")]),
                "IN": region(flatrate=[NETFLIX]),
                "GB": region(buy=[provider(3, "Google Play")]),
            }
        }
    )


@pytest.fixture
def film(db):
    return add_movie(db, "Inception", tmdb_id=TMDB_ID).id


@pytest.fixture
def now(monkeypatch):
    """A clock the test moves by hand."""
    time = [1000.0]
    monkeypatch.setattr(watch_providers, "clock", lambda: time[0])
    return time


def get(client, movie_id, query=""):
    return client.get(f"/movies/{movie_id}/providers{query}")


def use(fake):
    app.dependency_overrides[get_tmdb] = lambda: fake


def answer(client, film, data):
    """The response when TMDB's `results` for the film is `data`."""
    use(FakeTMDB(providers_by_id={TMDB_ID: data}))
    response = get(client, film)
    assert response.status_code == 200, response.text
    return response.json()


def empty(code="IN", regions=()):
    return {"region": code, "link": None, **{g: [] for g in GROUPS}, "regions": list(regions)}


def assert_unavailable(response):
    assert response.status_code == 503, response.text
    assert response.json()["code"] == "providers_unavailable"
    assert response.headers["retry-after"] == "60"


# ---------- the answer ----------


def test_the_contract_shape(client, film):
    assert get(client, film, "?region=IN").json() == {
        "region": "IN",
        "link": LINK,
        "stream": [
            {
                "id": 8,
                "name": "Netflix",
                "logo_path": "/x.png",
                "url": "https://www.netflix.com/search?q=Inception",  # no Wikidata here
                "url_kind": "search",
            }
        ],
        "free": [],
        "ads": [],
        "rent": [],
        "buy": [],
        "regions": ["GB", "IN", "US"],
    }


@pytest.mark.parametrize("query", ["", "?region=in", "?region=In"])
def test_region_defaults_to_india_and_ignores_case(client, film, query):
    body = get(client, film, query).json()
    assert body["region"] == "IN" and body["stream"][0]["name"] == "Netflix"


@pytest.mark.parametrize("bad", ["", "I", "IND", "1N", "I%20", "IN%0A", "%C3%A9%C3%A9"])
def test_a_bad_region_is_refused(client, film, tmdb, bad):
    assert get(client, film, f"?region={bad}").status_code == 422
    assert tmdb.calls == []


def test_the_link_is_the_requested_regions(client, film):
    assert get(client, film, "?region=us").json()["link"].endswith("locale=US")


def test_a_region_without_data(client, film):
    assert get(client, film, "?region=FR").json() == empty("FR", ["GB", "IN", "US"])


def test_a_film_without_data(client, film):
    assert answer(client, film, {}) == empty()


def test_a_film_tmdb_does_not_have_is_empty_and_asked_once(client, film):
    fake = FakeTMDB()  # no providers for any film: 404
    use(fake)
    assert get(client, film).json() == empty()
    assert get(client, film).json() == empty()
    assert len(fake.calls) == 1 and not catalog_fill.breaker.is_open


def test_an_unknown_film_is_404(client, tmdb):
    response = get(client, 999_999)
    assert response.status_code == 404 and response.json()["detail"] == "Movie not found"
    assert tmdb.calls == []


def test_an_id_too_big_for_the_database_behaves_like_the_film_route(client):
    # The database refuses it, which app/errors.py turns into a 422, as on
    # GET /movies/{id}. (One request only: the shared test transaction is
    # unusable after a refused query.)
    assert get(client, 99_999_999_999).status_code == 422


def test_providers_are_ordered_by_priority_then_id_and_unique(client, film):
    entries = [provider(5, "E", 2), provider(9, "I", 1), provider(4, "D", 1), provider(5, "E again", 7)]
    body = answer(client, film, {"IN": region(flatrate=entries)})
    assert [p["id"] for p in body["stream"]] == [4, 9, 5]
    assert body["stream"][2]["name"] == "E"


def test_every_group_is_mapped_and_a_provider_may_be_in_two(client, film):
    data = region(flatrate=[NETFLIX], free=[NETFLIX], ads=[NETFLIX], rent=[NETFLIX], buy=[NETFLIX])
    body = answer(client, film, {"IN": data})
    assert all([p["id"] for p in body[g]] == [8] for g in GROUPS)


def test_a_group_holds_at_most_30(client, film):
    entries = [provider(i, f"P{i}", i) for i in range(1, 51)]
    body = answer(client, film, {"IN": region(rent=entries)})
    assert [p["id"] for p in body["rent"]] == list(range(1, 31))


def test_names_are_cleaned(client, film):
    entries = [
        provider(1, "  Net\u202eflix\x00\n Plus  "),
        provider(2, "x" * 80),
        provider(3, "x" * 81),
        provider(4, " \u200b "),
        provider(5, "Bad\ud800"),
    ]
    body = answer(client, film, {"IN": region(flatrate=entries)})
    assert [p["name"] for p in body["stream"]] == ["Netflix Plus", "x" * 80, "Bad"]


# ---------- hostile or broken input from TMDB ----------


@pytest.mark.parametrize(
    "link",
    [
        "http://www.themoviedb.org/movie/1",
        "https://themoviedb.org.evil.com/movie/1",
        "https://evil.com/movie/1",
        "https://user@www.themoviedb.org/movie/1",
        "https://www.themoviedb.org:444/movie/1",
        "https://www.themoviedb.org/tv/1",
        "javascript:alert(1)",
        "//www.themoviedb.org/movie/1",
        "https://www.themoviedb.org/movie/1\n",
        "https://www.themoviedb.org/movie/a b",
        "https://[broken/movie/1",
        "https://www.themoviedb.org/movie/" + "a" * 300,
        None,
        42,
    ],
)
def test_a_link_we_do_not_trust_becomes_null(client, film, link):
    body = answer(client, film, {"IN": region(link=link, flatrate=[NETFLIX])})
    assert body["link"] is None and body["stream"]


def test_the_bare_domain_is_trusted(client, film):
    link = "https://themoviedb.org/movie/1/watch"
    assert answer(client, film, {"IN": region(link=link, flatrate=[NETFLIX])})["link"] == link


@pytest.mark.parametrize(
    "logo",
    [
        None,
        5,
        "x.png",
        "//evil.com/x.png",
        "/../x.png",
        "/a/b.png",
        "/x.gif",
        "/x.png?a=1",
        "/x.png\n",
        "/" + "a" * 101 + ".png",
    ],
)
def test_a_bad_logo_becomes_null(client, film, logo):
    body = answer(client, film, {"IN": region(flatrate=[provider(8, "Netflix", logo=logo)])})
    assert [(p["id"], p["name"], p["logo_path"]) for p in body["stream"]] == [(8, "Netflix", None)]


def test_malformed_entries_are_skipped_one_by_one(client, film):
    broken = [
        None,
        "text",
        {},
        provider(True, "Bool id"),
        provider("8", "Text id"),
        provider(-1, "Negative"),
        provider(2**40, "Huge"),
        provider(2, None),
        provider(3, 3),
    ]
    data = {
        "IN": region(flatrate=[*broken, NETFLIX], rent="not a list", buy=None),
        "US": "not an object",
        "GB": region(flatrate=[None]),  # nothing valid: not a region we offer
        "usa": region(flatrate=[NETFLIX]),
        "de": region(flatrate=[NETFLIX]),
    }
    body = answer(client, film, data)
    assert [p["id"] for p in body["stream"]] == [8]
    assert body["rent"] == body["buy"] == [] and body["regions"] == ["IN"]


@pytest.mark.parametrize("priority", [True, "1", None, 1.5])
def test_a_provider_with_a_bad_priority_goes_last(client, film, priority):
    entries = [provider(1, "Odd", priority), provider(2, "Normal", 50)]
    body = answer(client, film, {"IN": region(flatrate=entries)})
    assert [p["id"] for p in body["stream"]] == [2, 1]


@pytest.mark.parametrize("body", [b"<html>", b"[]", b"null", b"{}", b'{"results": []}', b'{"results": null}'])
def test_a_wrong_shaped_answer_counts_as_a_failure(client, film, body):
    real, seen = make_client(httpx.Response(200, content=body))
    use(real)
    for _ in range(3):
        assert_unavailable(get(client, film))
    assert len(seen) == 3 and catalog_fill.breaker.is_open


# ---------- caching ----------


def test_one_call_serves_every_region(client, film, tmdb):
    for code in ("IN", "US", "GB", "FR"):
        assert get(client, film, f"?region={code}").status_code == 200
    assert tmdb.calls == [("watch_providers", TMDB_ID)]


def test_asked_again_after_12_hours(client, film, tmdb, now):
    get(client, film)
    now[0] += 12 * HOUR - 1
    get(client, film)
    assert len(tmdb.calls) == 1
    tmdb.providers_by_id[TMDB_ID] = {"IN": region(free=[NETFLIX])}
    now[0] += 1
    body = get(client, film).json()
    assert len(tmdb.calls) == 2 and body["free"] and not body["stream"]


def test_stale_answer_when_tmdb_fails_then_503_after_48_hours(client, film, tmdb, now):
    good = get(client, film).json()
    tmdb.fail = True
    now[0] += 13 * HOUR
    assert get(client, film).json() == good
    assert len(tmdb.calls) == 2
    now[0] += 35 * HOUR  # 48 h after it was fetched
    assert_unavailable(get(client, film))


@pytest.mark.parametrize("why", ["no token", "breaker open", "over budget"])
def test_when_tmdb_cannot_be_asked(client, db, film, tmdb, now, monkeypatch, why):
    cached = get(client, film).json()
    other = add_movie(db, "Other").id
    if why == "no token":
        use(None)
    elif why == "breaker open":
        for _ in range(3):
            catalog_fill.breaker.failure()
    else:
        monkeypatch.setattr(catalog_fill, "PER_IP", ratelimit.Limit("tmdb:ip", 0, 600))
    now[0] += 13 * HOUR
    assert get(client, film).json() == cached  # stale beats nothing
    assert_unavailable(get(client, other))
    assert len(tmdb.calls) == 1


def test_cache_hits_cost_no_budget(client, film, tmdb, monkeypatch):
    monkeypatch.setattr(catalog_fill, "PER_IP", ratelimit.Limit("tmdb:ip", 1, 600))
    for _ in range(5):
        assert get(client, film).status_code == 200
    assert len(tmdb.calls) == 1


def test_an_oversized_answer_is_served_but_not_cached(client, film, tmdb, monkeypatch):
    monkeypatch.setattr(watch_providers, "MAX_BLOB_BYTES", 10)
    for _ in range(2):
        assert get(client, film).json()["stream"]
    assert len(tmdb.calls) == 2


class PoolSpy(FakeTMDB):
    def __init__(self, pool, **kwargs):
        super().__init__(**kwargs)
        self.pool, self.in_use = pool, []

    def watch_providers(self, tmdb_id):
        self.in_use.append(self.pool.checkedout())
        return super().watch_providers(tmdb_id)


class WikidataSpy:
    def __init__(self, pool):
        self.pool, self.in_use = pool, []

    def search(self, tmdb_id):
        self.in_use.append(self.pool.checkedout())
        return {"query": {"search": [{"title": "Q1"}]}}

    def entity(self, qid):
        self.in_use.append(self.pool.checkedout())
        return {"entities": {qid: {"claims": {}}}}


def test_no_database_connection_is_held_during_the_call(pooled):  # noqa: F811
    real, factory = pooled
    watch_providers.reset()
    watch_links.reset()
    with factory() as db:
        movie_id = add_movie(db, "Inception", tmdb_id=TMDB_ID).id
        db.commit()
    spy = PoolSpy(real.pool, providers_by_id={TMDB_ID: {"IN": region(flatrate=[NETFLIX])}})
    wikidata = WikidataSpy(real.pool)
    app.dependency_overrides[get_tmdb] = lambda: spy
    app.dependency_overrides[get_wikidata] = lambda: wikidata
    assert app.dependency_overrides[get_db]
    client = TestClient(app)
    assert client.get(f"/movies/{movie_id}/providers").status_code == 200
    assert spy.in_use == [0]
    assert wikidata.in_use == [0, 0]
    # TMDB's answer is cached now (no budget check, so no commit on that side).
    watch_links.reset()
    wikidata.in_use.clear()
    assert client.get(f"/movies/{movie_id}/providers").status_code == 200
    assert wikidata.in_use == [0, 0]
    assert real.pool.checkedout() == 0


# ---------- the pieces underneath ----------


def test_the_cache_stores_values_that_expire_and_get_evicted():
    time = [0.0]
    cache = TTLCache(2, clock=lambda: time[0])
    cache.set("a", b"1", 10)
    cache.set("b", b"2", 20)
    assert cache.get("a") == b"1" and cache.get("missing") is None
    cache.set("c", b"3", 20)  # "b" is now the least recently used
    assert cache.get("b") is None and len(cache) == 2
    time[0] = 10.0
    assert cache.get("a") is None and "c" in cache and len(cache) == 1


def test_the_client_asks_the_providers_url_with_the_token_in_a_header():
    real, seen = make_client(OK)
    assert real.watch_providers(TMDB_ID) == []
    assert seen[0].url.path == f"/3/movie/{TMDB_ID}/watch/providers"
    assert seen[0].headers["authorization"] == "Bearer secret-token"


def test_providers_have_their_own_budget_apart_from_searches(client, db, monkeypatch):
    fake = FakeTMDB(providers_by_id={1: {}, 2: {}}, search_results={"matrix": []})
    app.dependency_overrides[get_tmdb] = lambda: fake
    monkeypatch.setattr(watch_providers, "EVERYONE", ratelimit.Limit("tmdb:providers", 1, 3600))
    films = [add_movie(db, f"F{i}", tmdb_id=i).id for i in (1, 2)]
    assert [client.get(f"/movies/{i}/providers").status_code for i in films] == [200, 503]
    client.get("/movies?q=matrix")
    assert fake.calls[-1] == ("search", "matrix")
