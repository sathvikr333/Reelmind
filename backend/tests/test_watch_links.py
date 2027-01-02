"""The links added to GET /movies/{id}/providers (app/watch_links.py).

Wikidata is always a fake or a mock transport here, and so is TMDB: no network.
"""

from urllib.parse import quote

import httpx
import pytest

from app import catalog_fill, ratelimit, watch_links
from app.config import Settings
from app.main import app
from app.wikidata import WIKIDATA_API, WikidataClient, get_wikidata
from tests.conftest import FakeTMDB
from tests.test_movies import add_movie
from tests.test_watch_providers import provider, region

TMDB_ID = 27205
TITLE = "Inception"
HOUR = 60 * 60
DAY = 24 * HOUR

NETFLIX = provider(8, "Netflix")
PRIME = provider(119, "Amazon Prime Video")
APPLE = provider(350, "Apple TV+")
HOTSTAR = provider(2336, "JioHotstar")

PRIME_ID = "0ABCDEFGHIJKLMNOPQRS"
ASIN = "B00ABCDEFG"
APPLE_ID = "umc.cmc.0123456789abcdefghij"


def claim(value, rank="normal", ended=False):
    result = {"mainsnak": {"snaktype": "value", "datavalue": {"value": value, "type": "string"}}, "rank": rank}
    if ended:
        result["qualifiers"] = {"P582": [{}]}
    return result


ALL_IDS = {
    "P1874": "70131314",
    "P14440": PRIME_ID,
    "P8055": ASIN,
    "P9586": APPLE_ID,
    "P11049": "1260000000",
}


def item(tmdb_id=TMDB_ID, **properties):
    """A film's claims; a property is one id, or a list of claims."""
    claims = {"P4947": [claim(str(tmdb_id))]}
    for name, value in properties.items():
        claims[name] = value if isinstance(value, list) else [claim(value)]
    return claims


class FakeWikidata:
    """Stands in for app.wikidata.WikidataClient. `claims` is one item's claims;
    `hits` overrides what the search finds."""

    def __init__(self, claims=None, hits=None, error=None):
        self.claims = item(**ALL_IDS) if claims is None else claims
        self.hits = ["Q25188"] if hits is None else hits
        self.error = error
        self.calls = []

    def search(self, tmdb_id):
        self.calls.append(("search", tmdb_id))
        if self.error:
            raise self.error
        return {"query": {"search": [{"title": qid} for qid in self.hits]}}

    def entity(self, qid):
        self.calls.append(("entity", qid))
        return {"entities": {qid: {"claims": self.claims}}}


@pytest.fixture
def wikidata():
    return FakeWikidata()


@pytest.fixture
def film(db):
    return add_movie(db, TITLE, tmdb_id=TMDB_ID).id


@pytest.fixture
def now(monkeypatch):
    time = [1000.0]
    monkeypatch.setattr(watch_links, "clock", lambda: time[0])
    return time


def use(fake):
    app.dependency_overrides[get_wikidata] = lambda: fake
    return fake


def offer(client, film, *providers, code="IN", group="flatrate"):
    """The providers in the answer when TMDB lists these ones."""
    from app import watch_providers
    from app.tmdb import get_tmdb

    watch_providers.reset()
    fake = FakeTMDB(providers_by_id={TMDB_ID: {code: region(**{group: list(providers)})}})
    app.dependency_overrides[get_tmdb] = lambda: fake
    response = client.get(f"/movies/{film}/providers?region={code}")
    assert response.status_code == 200, response.text
    body = response.json()
    return body["stream" if group == "flatrate" else group]


def links(client, film, *providers, **kwargs):
    return [(p["url"], p["url_kind"]) for p in offer(client, film, *providers, **kwargs)]


def link(client, film, one, **kwargs):
    return links(client, film, one, **kwargs)[0]


# ---------- exact pages ----------


@pytest.mark.parametrize(
    ("provider_id", "url"),
    [
        *[(i, "https://www.netflix.com/title/70131314") for i in (8, 175, 1796)],
        *[(i, f"https://www.primevideo.com/detail/{PRIME_ID}") for i in (9, 10, 119, 613, 2100)],
        *[(i, f"https://tv.apple.com/in/movie/{APPLE_ID}") for i in (2, 350)],
        (2336, "https://www.hotstar.com/in/1260000000"),
    ],
)
def test_the_films_own_page(client, film, provider_id, url):
    assert link(client, film, provider(provider_id, "Some name")) == (url, "film")


def test_every_group_gets_links_and_keeps_its_fields(client, film):
    for group in ("flatrate", "free", "ads", "rent", "buy"):
        assert offer(client, film, NETFLIX, group=group) == [
            {
                "id": 8,
                "name": "Netflix",
                "logo_path": "/x.png",
                "url": "https://www.netflix.com/title/70131314",
                "url_kind": "film",
            }
        ]


def test_apples_address_names_the_country(client, film):
    assert link(client, film, APPLE, code="GB")[0] == f"https://tv.apple.com/gb/movie/{APPLE_ID}"


def test_amazon_com_only_in_the_us_and_only_without_a_prime_video_id(client, film, wikidata):
    wikidata.claims = item(P8055=ASIN)
    assert link(client, film, PRIME, code="US") == (f"https://www.amazon.com/gp/video/detail/{ASIN}", "film")
    assert link(client, film, PRIME, code="IN") == (
        "https://www.primevideo.com/search?phrase=Inception",
        "search",
    )


def test_the_prime_video_id_wins_over_amazon_com(client, film):
    assert link(client, film, PRIME, code="US")[0] == f"https://www.primevideo.com/detail/{PRIME_ID}"


def test_jiohotstar_outside_india_has_no_link_and_asks_nothing(client, film, wikidata):
    assert link(client, film, HOTSTAR, code="US") == (None, None)
    assert wikidata.calls == []


@pytest.mark.parametrize(
    ("name", "url"),
    [
        ("Lionsgate Play Amazon Channel", f"https://www.primevideo.com/detail/{PRIME_ID}"),
        ("MGM+ AMAZON CHANNEL", f"https://www.primevideo.com/detail/{PRIME_ID}"),
        ("MUBI Apple TV Channel", f"https://tv.apple.com/in/movie/{APPLE_ID}"),
        ("Starz apple tv channel", f"https://tv.apple.com/in/movie/{APPLE_ID}"),
    ],
)
def test_channels_are_watched_inside_the_service(client, film, name, url):
    assert link(client, film, provider(9999, name)) == (url, "film")


@pytest.mark.parametrize("name", ["Netflix", "Amazon Channel", "Netflix basic with Ads", "Amazon Channel Plus"])
def test_names_alone_mean_nothing(client, film, name):
    assert link(client, film, provider(9999, name)) == (None, None)


# ---------- the service's search, or nothing ----------


@pytest.mark.parametrize(
    ("provider_id", "url"),
    [
        (8, "https://www.netflix.com/search?q=Inception"),
        (9, "https://www.primevideo.com/search?phrase=Inception"),
        (350, "https://tv.apple.com/in/search?term=Inception"),
        (11, "https://mubi.com/en/search/films?query=Inception"),
        (192, "https://www.youtube.com/results?search_query=Inception"),
        (3, "https://play.google.com/store/search?q=Inception&c=movies"),
        (315, "https://www.hoichoi.tv/search?q=Inception"),
        (2336, None),
    ],
)
def test_without_an_id_the_services_search(client, film, wikidata, provider_id, url):
    wikidata.hits = []
    assert link(client, film, provider(provider_id, "X")) == (url, "search" if url else None)


@pytest.mark.parametrize("name", ["Zee5", "Sony Liv", "Disney Plus", "Hulu", "HBO Max"])
def test_a_service_we_cannot_link_to(client, film, wikidata, name):
    assert link(client, film, provider(9999, name)) == (None, None)
    assert wikidata.calls == []


@pytest.mark.parametrize("provider_id", [11, 192, 3, 315])
def test_search_only_services_ask_wikidata_nothing(client, film, wikidata, provider_id):
    assert link(client, film, provider(provider_id, "X"))[1] == "search"
    assert wikidata.calls == []


def test_one_provider_that_can_use_an_id_is_enough(client, film, wikidata):
    got = links(client, film, provider(192, "YouTube", 1), provider(8, "Netflix", 2))
    assert [kind for _, kind in got] == ["search", "film"]
    assert [name for name, _ in wikidata.calls] == ["search", "entity"]


@pytest.mark.parametrize("title", ["Fast & Furious #9?", "a/b=c%20 d+e", "Amélie 千と千尋 🎬", "{t} {region}"])
def test_the_title_cannot_change_the_address(client, db, wikidata, title):
    wikidata.hits = []
    movie_id = add_movie(db, title, tmdb_id=TMDB_ID).id
    encoded = quote(title, safe="")
    assert link(client, movie_id, NETFLIX)[0] == f"https://www.netflix.com/search?q={encoded}"
    assert not set("&#?/ ") & set(encoded)


# ---------- anyone can edit Wikidata ----------


@pytest.mark.parametrize(
    "value",
    [
        "70131314/../../login",
        "70131314?x=1",
        "70131314\n",
        "https://evil.com",
        "12345",
        "123456789",
        "７0131314",  # a full-width digit
        "٧٠١٣١٣١٤",  # Arabic digits
        "",
        70131314,
        None,
        {"id": "Q1"},
    ],
)
def test_a_hostile_id_is_never_used(client, film, wikidata, value):
    wikidata.claims = item(P1874=[claim(value)])
    assert link(client, film, NETFLIX) == ("https://www.netflix.com/search?q=Inception", "search")


@pytest.mark.parametrize(
    ("prop", "value", "one"),
    [
        ("P14440", "0abcdefghijklmnopqrs", PRIME),
        ("P14440", "A" * 33, PRIME),
        ("P8055", "A00ABCDEFG", PRIME),
        ("P9586", "umc.cmc.0123456789abcdefghij/x", APPLE),
        ("P9586", "umcXcmcX0123456789abcdefghij", APPLE),
        ("P11049", "123456/x", HOTSTAR),
    ],
)
def test_each_kind_of_id_is_checked(client, film, wikidata, prop, value, one):
    wikidata.claims = item(**{prop: value})
    code = "US" if prop == "P8055" else "IN"
    assert link(client, film, one, code=code)[1] != "film"


@pytest.mark.parametrize(
    ("claims", "expected"),
    [
        ([claim("11111111", "deprecated")], None),
        ([claim("11111111", ended=True)], None),
        ([claim("11111111", "preferred", ended=True), claim("22222222")], "22222222"),
        ([claim("11111111", "deprecated"), claim("22222222")], "22222222"),
        ([claim("11111111"), claim("22222222", "preferred")], "22222222"),
        ([claim("bad", "preferred"), claim("22222222")], "22222222"),
        ([None, "x", {}, {"rank": "normal", "mainsnak": {"snaktype": "novalue"}}, claim("22222222")], "22222222"),
    ],
)
def test_which_claim_counts(client, film, wikidata, claims, expected):
    wikidata.claims = item(P1874=claims)
    url, kind = link(client, film, NETFLIX)
    if expected:
        assert (url, kind) == (f"https://www.netflix.com/title/{expected}", "film")
    else:
        assert kind == "search"


@pytest.mark.parametrize(
    "fake",
    [
        FakeWikidata(hits=[]),
        FakeWikidata(hits=["Q1", "Q2"]),
        FakeWikidata(claims=item(999, **ALL_IDS)),
        FakeWikidata(claims={"P1874": [claim("70131314")]}),
        FakeWikidata(claims={"P4947": [claim(str(TMDB_ID), "deprecated")], "P1874": [claim("70131314")]}),
    ],
    ids=["no item", "two items", "another film", "no tmdb id", "tmdb id withdrawn"],
)
def test_an_item_we_are_not_sure_of_is_not_used(client, film, fake):
    use(fake)
    assert link(client, film, NETFLIX)[1] == "search"


@pytest.mark.parametrize("qid", ["Q1|Q2", "P31", "Q", "", "Q1\n", None, 5])
def test_a_strange_item_name_is_not_asked_for(client, film, wikidata, qid):
    wikidata.hits = [qid]
    assert link(client, film, NETFLIX)[1] == "search"
    assert [name for name, _ in wikidata.calls] == ["search"]


# ---------- Wikidata failing ----------


def real_client(handler):
    return WikidataClient("test-agent/1.0", transport=httpx.MockTransport(handler))


def raising(error):
    def handler(request):
        raise error

    return handler


FOUND = {"query": {"search": [{"title": "Q1"}]}}

FAILURES = {
    "timeout": raising(httpx.ReadTimeout("slow")),
    "down": raising(httpx.ConnectError("down")),
    "500": lambda r: httpx.Response(500),
    "429": lambda r: httpx.Response(429),
    "404": lambda r: httpx.Response(404),
    "redirect": lambda r: httpx.Response(302, headers={"Location": "https://evil.example/"}),
    "html": lambda r: httpx.Response(200, content=b"<html>"),
    "list": lambda r: httpx.Response(200, json=[]),
    "null": lambda r: httpx.Response(200, json=None),
    "api error": lambda r: httpx.Response(200, json={"error": {"code": "maxlag"}}),
    "search not a list": lambda r: httpx.Response(200, json={"query": {"search": 5}}),
    "hit not an object": lambda r: httpx.Response(200, json={"query": {"search": ["Q1"]}}),
    "very deep": lambda r: httpx.Response(200, content=b"[" * 100_000),
    "entity missing": lambda r: httpx.Response(200, json=FOUND if "search" in str(r.url) else {"entities": {}}),
    "claims not an object": lambda r: httpx.Response(
        200, json=FOUND if "search" in str(r.url) else {"entities": {"Q1": {"claims": "x"}}}
    ),
}


@pytest.mark.parametrize("handler", FAILURES.values(), ids=FAILURES.keys())
def test_a_failure_still_gives_search_links(client, film, handler):
    use(real_client(handler))
    for _ in range(3):
        watch_links.reset_cache()
        assert link(client, film, NETFLIX) == ("https://www.netflix.com/search?q=Inception", "search")
    assert watch_links.breaker.is_open
    assert not catalog_fill.breaker.is_open


def test_an_open_breaker_stops_asking_and_tmdb_search_carries_on(client, film, wikidata):
    for _ in range(3):
        watch_links.breaker.failure()
    assert link(client, film, NETFLIX)[1] == "search"
    assert wikidata.calls == []
    assert not catalog_fill.breaker.is_open


def test_a_tmdb_outage_does_not_stop_wikidata(client, film, wikidata, monkeypatch):
    link(client, film, NETFLIX)  # TMDB's answer is now cached
    watch_links.reset()
    for _ in range(3):
        catalog_fill.breaker.failure()
    response = client.get(f"/movies/{film}/providers")
    assert response.json()["stream"][0]["url_kind"] == "film"


def test_without_a_client_there_are_search_links(client, film):
    use(None)
    assert link(client, film, NETFLIX)[1] == "search"


# ---------- caching and budget ----------


@pytest.mark.parametrize(
    ("fake", "kept"),
    [
        (FakeWikidata(), 7 * DAY),
        (FakeWikidata(hits=[]), DAY),
        (FakeWikidata(claims=item()), DAY),
        (FakeWikidata(error=httpx.ConnectError("down")), 5 * 60),
    ],
    ids=["found", "no item", "item without ids", "failed"],
)
def test_how_long_an_answer_is_kept(client, film, now, fake, kept):
    use(fake)
    fake.calls.clear()
    link(client, film, NETFLIX)
    asked = len(fake.calls)
    now[0] += kept - 1
    link(client, film, NETFLIX)
    assert len(fake.calls) == asked
    now[0] += 1
    link(client, film, NETFLIX)
    assert len(fake.calls) == 2 * asked


def test_one_lookup_serves_every_region_and_service(client, film, wikidata):
    link(client, film, NETFLIX)
    assert link(client, film, APPLE, code="GB")[1] == "film"
    assert wikidata.calls == [("search", TMDB_ID), ("entity", "Q25188")]


def test_the_cache_has_a_size_limit():
    assert watch_links._cache.max_items == watch_links.MAX_FILMS


@pytest.mark.parametrize("which", ["EVERYONE", "PER_IP"])
def test_wikidata_has_its_own_budget(client, db, film, wikidata, monkeypatch, which):
    monkeypatch.setattr(watch_links, which, ratelimit.Limit("wikidata:test", 0, 3600))
    assert link(client, film, NETFLIX)[1] == "search"
    assert wikidata.calls == []
    # Refused is not remembered: the next window may ask.
    monkeypatch.setattr(watch_links, which, ratelimit.Limit("wikidata:test2", 5, 3600))
    assert link(client, film, NETFLIX)[1] == "film"


def test_the_lookup_leaves_the_tmdb_budget_alone(client, db, film):
    link(client, film, NETFLIX)
    assert ratelimit.count(db, watch_links.EVERYONE, "total") == 1
    assert ratelimit.count(db, catalog_fill.PER_IP, "testclient") == 1  # TMDB's one call
    assert ratelimit.count(db, watch_links.PER_IP, "testclient") == 1


# ---------- the client ----------


def test_the_two_requests(client, film):
    seen = []

    def handler(request):
        seen.append(request)
        if request.url.params["action"] == "query":
            return httpx.Response(200, json=FOUND)
        return httpx.Response(200, json={"entities": {"Q1": {"claims": item(**ALL_IDS)}}})

    use(real_client(handler))
    assert link(client, film, NETFLIX)[1] == "film"
    assert [dict(r.url.params) for r in seen] == [
        {
            "action": "query",
            "list": "search",
            "srsearch": f"haswbstatement:P4947={TMDB_ID}",
            "srlimit": "2",
            "srnamespace": "0",
            "format": "json",
        },
        {"action": "wbgetentities", "ids": "Q1", "props": "claims", "format": "json"},
    ]
    for request in seen:
        assert request.method == "GET" and str(request.url).startswith(WIKIDATA_API + "?")
        assert request.headers["user-agent"] == "test-agent/1.0"
        assert "authorization" not in request.headers and "cookie" not in request.headers


def test_the_client_has_a_short_timeout_and_follows_no_redirect():
    http = WikidataClient("x")._http
    assert http.timeout == httpx.Timeout(2.5) and http.follow_redirects is False


def test_the_shared_client_uses_the_configured_user_agent(monkeypatch):
    from app import wikidata as module

    monkeypatch.setattr(module, "_client", None)
    monkeypatch.setattr(module.settings, "wikidata_user_agent", "films/2.0 (ops contact)")
    first = module.get_wikidata()
    assert first is module.get_wikidata()
    assert first._http.headers["user-agent"] == "films/2.0 (ops contact)"
    first.close()


def test_the_default_user_agent_names_nobody():
    assert Settings.model_fields["wikidata_user_agent"].default is None


@pytest.mark.parametrize(("given", "kept"), [(" a/1 (x)\n", "a/1 (x)"), ("", None), ("  ", None), (None, None)])
def test_the_user_agent_setting_is_tidied(given, kept):
    assert Settings(wikidata_user_agent=given).wikidata_user_agent == kept


@pytest.mark.parametrize("bad", ["caf\u00e9/1.0", "a\nX-Evil: 1"])
def test_a_user_agent_no_header_can_carry_stops_the_start(bad):
    with pytest.raises(ValueError, match="WIKIDATA_USER_AGENT"):
        Settings(wikidata_user_agent=bad)


def test_without_a_contact_wikidata_is_not_asked(monkeypatch):
    from app import wikidata as module

    monkeypatch.setattr(module, "_client", None)
    monkeypatch.setattr(module.settings, "wikidata_user_agent", None)
    assert module.get_wikidata() is None


def test_an_answer_that_is_too_big_or_too_slow_is_dropped(monkeypatch):
    from app import wikidata as module

    client = real_client(lambda request: httpx.Response(200, json=FOUND))
    assert client.search(1) == FOUND
    monkeypatch.setattr(module, "MAX_BYTES", 5)
    with pytest.raises(ValueError, match="too big"):
        client.search(1)
    monkeypatch.setattr(module, "MAX_BYTES", 5000)
    times = iter([0.0, 60.0])
    monkeypatch.setattr(module.time, "monotonic", lambda: next(times))
    with pytest.raises(httpx.ReadTimeout):
        client.search(1)
