"""A film's cast, an actor's page and their filmography.

TMDB is always FakeTMDB or a mock transport here: no network.
"""

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, func, select

from app import catalog_fill, people_info, ratelimit
from app.main import app
from app.models import Movie
from app.tmdb import get_tmdb
from tests.conftest import FakeTMDB
from tests.test_movies import add_movie
from tests.test_tmdb_client import make_client, pooled  # noqa: F401  (pooled is a fixture)

FILM = 27205
LEO = 6193
HOUR = 60 * 60


def actor(person_id, name, order=0, character="Cobb", photo="/leo.jpg", **extra):
    return {"id": person_id, "name": name, "order": order, "character": character, "profile_path": photo, **extra}


def credit(tmdb_id, title="Film", released="2010-07-15", character="Cobb", **extra):
    return {
        "id": tmdb_id,
        "title": title,
        "release_date": released,
        "character": character,
        "overview": "A plot.",
        "poster_path": "/p.jpg",
        "vote_average": 8.4,
        "vote_count": 100,
        "popularity": 5.5,
        **extra,
    }


def someone(*credits, crew=(), **extra):
    return {
        "id": LEO,
        "name": "Leonardo DiCaprio",
        "known_for_department": "Acting",
        "biography": "Line one.\n\nLine two.",
        "birthday": "1974-11-11",
        "deathday": None,
        "place_of_birth": "Los Angeles, California, USA",
        "profile_path": "/leo.jpg",
        "adult": False,
        "movie_credits": {"cast": list(credits), "crew": list(crew)},
        **extra,
    }


@pytest.fixture
def tmdb():
    return FakeTMDB(
        credits_by_id={FILM: {"cast": [actor(LEO, "Leonardo DiCaprio")], "crew": []}},
        people_by_id={LEO: someone(credit(FILM, "Inception"))},
    )


@pytest.fixture
def film(db):
    return add_movie(db, "Inception", tmdb_id=FILM).id


@pytest.fixture
def now(monkeypatch):
    time = [1000.0]
    monkeypatch.setattr(people_info, "clock", lambda: time[0])
    return time


def use(fake):
    app.dependency_overrides[get_tmdb] = lambda: fake


def cast_from(client, film, entries):
    use(FakeTMDB(credits_by_id={FILM: {"cast": entries}}))
    response = client.get(f"/movies/{film}/cast")
    assert response.status_code == 200, response.text
    return response.json()


def person_from(client, data):
    use(FakeTMDB(people_by_id={LEO: data}))
    return client.get(f"/people/{LEO}")


def films_from(client, *credits, **extra):
    use(FakeTMDB(people_by_id={LEO: someone(*credits, **extra)}))
    response = client.get(f"/people/{LEO}/films")
    assert response.status_code == 200, response.text
    return response.json()["items"]


def assert_unavailable(response, code):
    assert response.status_code == 503, response.text
    assert response.json()["code"] == code and response.headers["retry-after"] == "60"


# ---------- cast ----------


def test_cast_contract(client, film):
    assert client.get(f"/movies/{film}/cast").json() == [
        {"person_id": LEO, "name": "Leonardo DiCaprio", "character": "Cobb", "profile_path": "/leo.jpg"}
    ]


def test_cast_is_in_billing_order_and_limited(client, film):
    entries = [actor(i, f"Actor {i}", order=i) for i in range(30, 0, -1)]
    assert [p["person_id"] for p in cast_from(client, film, entries)] == list(range(1, 13))


def test_two_roles_are_one_person(client, film):
    entries = [actor(1, "A", 0, "Jekyll"), actor(1, "A", 1, "Hyde"), actor(1, "A", 2, "Hyde"), actor(1, "A", 3, "")]
    assert [p["character"] for p in cast_from(client, film, entries)] == ["Jekyll / Hyde"]


def test_bad_cast_entries_are_left_out(client, film):
    broken = [None, 5, {}, actor(True, "Bool"), actor(-1, "Neg"), actor(2**40, "Huge"), actor(2, None), actor(3, " ")]
    cast = cast_from(client, film, [*broken, actor(9, "Ok", "first", None, None), actor(10, "Adult", adult=True)])
    assert cast == [{"person_id": 9, "name": "Ok", "character": None, "profile_path": None}]


@pytest.mark.parametrize("photo", ["//evil.com/x.png", "x.png", "/a/b.png", "/x.png?a=1", "/x.png\n", 5])
def test_a_bad_photo_path_becomes_null(client, film, photo):
    assert cast_from(client, film, [actor(1, "A", photo=photo)])[0]["profile_path"] is None


def test_a_film_without_cast(client, film):
    assert cast_from(client, film, []) == []
    people_info.reset()
    use(FakeTMDB())  # TMDB doesn't know the film: 404
    response = client.get(f"/movies/{film}/cast")
    assert response.status_code == 200 and response.json() == []


def test_cast_of_an_unknown_film_is_404(client, tmdb):
    assert client.get("/movies/999999/cast").status_code == 404
    assert tmdb.calls == []


def test_opening_a_new_film_needs_one_call_for_details_and_cast(client, db, tmdb):
    new = add_movie(db, "New", tmdb_id=77, details_fetched_at=None)
    tmdb.details_by_id[77] = {"id": 77, "title": "New", "credits": {"cast": [actor(1, "A")], "crew": []}}
    assert client.get(f"/movies/{new.id}").status_code == 200
    assert client.get(f"/movies/{new.id}/cast").json()[0]["name"] == "A"
    assert tmdb.calls == [("details", 77)]


# ---------- a person ----------


def test_person_contract(client):
    assert client.get(f"/people/{LEO}").json() == {
        "id": LEO,
        "name": "Leonardo DiCaprio",
        "known_for": "Acting",
        "biography": "Line one.\n\nLine two.",
        "birthday": "1974-11-11",
        "deathday": None,
        "place_of_birth": "Los Angeles, California, USA",
        "profile_path": "/leo.jpg",
        "films_total": 1,
    }


def test_missing_and_malformed_facts_are_null(client):
    minimal = {"id": LEO, "name": "X", "movie_credits": {"cast": []}}
    odd = {**minimal, "birthday": "1974", "deathday": 5, "biography": "  \n ", "place_of_birth": "", "profile_path": 1}
    facts = ("known_for", "biography", "birthday", "deathday", "place_of_birth", "profile_path")
    for data in (minimal, odd):
        people_info.reset()
        body = person_from(client, data).json()
        assert [body[f] for f in facts] == [None] * 6 and body["films_total"] == 0


def test_invisible_characters_are_removed_and_paragraphs_kept(client):
    body = person_from(client, someone(name="L\x00eo\u202e\ud800", biography="A\x00\r\n\n\n\nB\u202e")).json()
    assert (body["name"], body["biography"]) == ("Leo", "A\n\nB")


def test_unknown_and_adult_people_are_404_and_remembered(client, tmdb):
    for _ in range(2):
        assert client.get("/people/5").status_code == 404
        assert client.get("/people/5/films").status_code == 404
    assert len(people_info._people) == 0  # kept apart from real people
    assert tmdb.calls == [("person", 5)] and not catalog_fill.breaker.is_open
    for data in (someone(adult=True), someone(name=" ")):
        people_info.reset()
        assert person_from(client, data).status_code == 404


@pytest.mark.parametrize("bad", ["0", "-1", "abc", str(2**31), "1.5"])
def test_a_bad_person_id_is_refused(client, tmdb, bad):
    assert client.get(f"/people/{bad}").status_code == 422
    assert client.get(f"/people/{bad}/films").status_code == 422
    assert tmdb.calls == []


# ---------- filmography ----------


def test_filmography_contract(client, db, film):
    item = client.get(f"/people/{LEO}/films").json()["items"][0]
    movie = item.pop("movie")
    assert item == {
        "tmdb_id": FILM,
        "title": "Inception",
        "release_date": "2010-07-15",
        "poster_path": "/p.jpg",
        "vote_average": 8.4,
        "character": "Cobb",
    }
    assert movie == client.get(f"/movies/{film}").json()


def test_a_large_filmography_pages_without_gaps_or_repeats(client, db):
    # Several films a day (ties), some without a date, in a jumbled order.
    credits = [
        credit(i, f"Film {i}", "" if i % 50 == 0 else f"{1950 + i % 70}-01-01") for i in sorted(range(1, 331), key=hash)
    ]
    use(fake := FakeTMDB(people_by_id={LEO: someone(*credits)}))
    seen, cursor = [], None
    while True:
        page = client.get(f"/people/{LEO}/films", params={"cursor": cursor} if cursor else {}).json()
        seen += page["items"]
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert len(seen) == 330 and {i["tmdb_id"] for i in seen} == set(range(1, 331))
    dates = [i["release_date"] or "" for i in seen]
    assert dates == sorted(dates, reverse=True) and dates[-6:] == [""] * 6
    assert all(i["movie"]["tmdb_id"] == i["tmdb_id"] for i in seen)
    assert db.scalar(select(func.count()).select_from(Movie)) == 330
    assert fake.calls == [("person", LEO)]  # seventeen pages, one TMDB call


def test_each_film_once_and_no_adult_or_crew_only_films(client):
    items = films_from(
        client,
        credit(1, character="Jekyll"),
        credit(1, character="Hyde"),
        credit(2, adult=True),
        credit(3, released="2012-01-01", character=""),
        crew=[{**credit(4), "job": "Producer"}],
    )
    assert [(i["tmdb_id"], i["character"]) for i in items] == [(3, None), (1, "Jekyll / Hyde")]


def test_malformed_credits_are_repaired_or_left_out(client):
    odd = credit(
        1,
        released="soon",
        poster_path="//evil",
        vote_average=99,
        vote_count=-1,
        popularity=float("inf"),
        genre_ids="x",
        overview=5,
    )
    items = films_from(client, None, {}, credit(True), credit(2, title=None), odd)
    assert len(items) == 1 and items[0]["release_date"] is None and items[0]["poster_path"] is None
    assert items[0]["movie"]["vote_average"] is None and items[0]["movie"]["overview"] is None


def test_an_actor_without_films(client):
    assert films_from(client) == []


def test_films_we_already_have_are_not_overwritten(client, db):
    add_movie(db, "Our title", tmdb_id=1, runtime_minutes=148)
    items = films_from(client, credit(1, "Their title"), credit(2, "New"))
    assert {i["movie"]["title"] for i in items} == {"Our title", "New"}


@pytest.mark.parametrize("why", ["catalogue full", "per ip", "per day"])
def test_over_the_limits_new_films_are_listed_without_a_link(client, db, film, monkeypatch, why):
    if why == "catalogue full":
        monkeypatch.setattr(catalog_fill, "MAX_FILMS", -5)
    else:
        name = "PERSON_PAGES_PER_IP" if why == "per ip" else "PERSON_PAGES_A_DAY"
        monkeypatch.setattr(catalog_fill, name, ratelimit.Limit(name, 0, 600))
    items = films_from(client, credit(FILM), credit(5, "New", "2001-01-01", vote_average=0.0, vote_count=1))
    assert items[0]["movie"]["id"] == film
    assert items[1]["title"] == "New" and items[1]["movie"] is None and items[1]["vote_average"] is None
    assert db.scalar(select(func.count()).select_from(Movie)) == 1


def test_pages_whose_films_we_have_use_no_allowance(client, film, monkeypatch):
    monkeypatch.setattr(catalog_fill, "PERSON_PAGES_PER_IP", ratelimit.Limit("pp", 1, 600))
    for _ in range(3):
        client.get(f"/people/{LEO}/films")
    people_info.reset()
    assert films_from(client, credit(8))[0]["movie"] is not None  # the one page we may fill
    people_info.reset()
    assert films_from(client, credit(9))[0]["movie"] is None


def test_a_bad_cursor_is_400_and_limit_is_bounded(client):
    assert client.get(f"/people/{LEO}/films?cursor=nope").status_code == 400
    assert client.get(f"/people/{LEO}/films?limit=21").status_code == 422
    assert client.get(f"/people/{LEO}/films?limit=0").status_code == 422


# ---------- caching and failures ----------


def test_asked_again_after_a_day_and_an_old_answer_survives_an_outage(client, film, tmdb, now):
    urls = {f"/movies/{film}/cast": "cast_unavailable", f"/people/{LEO}": "person_unavailable"}
    good = {url: client.get(url).json() for url in urls}
    now[0] += 24 * HOUR - 1
    for url in urls:
        client.get(url)
    assert len(tmdb.calls) == 2
    now[0] += 1
    tmdb.fail = True
    for url in urls:
        assert client.get(url).json() == good[url]
    assert len(tmdb.calls) == 4
    now[0] += 6 * 24 * HOUR  # a week after it was fetched
    catalog_fill.breaker.reset()
    for url, code in urls.items():
        assert_unavailable(client.get(url), code)


@pytest.mark.parametrize("why", ["no token", "breaker open", "over budget"])
def test_when_tmdb_cannot_be_asked(client, film, tmdb, monkeypatch, why):
    if why == "no token":
        use(None)
    elif why == "breaker open":
        for _ in range(3):
            catalog_fill.breaker.failure()
    else:
        monkeypatch.setattr(people_info, "PER_IP", ratelimit.Limit("p", 0, 600))
    assert_unavailable(client.get(f"/movies/{film}/cast"), "cast_unavailable")
    assert_unavailable(client.get(f"/people/{LEO}"), "person_unavailable")
    assert_unavailable(client.get(f"/people/{LEO}/films"), "person_unavailable")
    assert tmdb.calls == []


def test_actor_pages_leave_the_search_budget_alone(client, film, tmdb, monkeypatch):
    monkeypatch.setattr(catalog_fill, "PER_IP", ratelimit.Limit("tmdb:ip", 0, 600))
    monkeypatch.setattr(catalog_fill, "EVERYONE", ratelimit.Limit("tmdb:all", 0, 600))
    assert client.get(f"/movies/{film}/cast").status_code == 200
    assert client.get(f"/people/{LEO}").status_code == 200


@pytest.mark.parametrize(
    "body", [b"<html>", b"[]", b"null", b"{}", b'{"cast": null}', b'{"id": 1, "name": "A", "movie_credits": {}}']
)
def test_a_wrong_shaped_answer_is_a_failure(client, film, body):
    real, _ = make_client(*[httpx.Response(200, content=body) for _ in range(2)])
    use(real)
    assert_unavailable(client.get(f"/movies/{film}/cast"), "cast_unavailable")
    assert_unavailable(client.get(f"/people/{LEO}"), "person_unavailable")


def test_an_oversized_answer_is_served_but_not_cached(client, tmdb, monkeypatch):
    monkeypatch.setattr(people_info, "MAX_BLOB_BYTES", 10)
    for _ in range(2):
        assert client.get(f"/people/{LEO}").status_code == 200
    assert len(tmdb.calls) == 2


class PoolSpy(FakeTMDB):
    def __init__(self, pool, **kwargs):
        super().__init__(**kwargs)
        self.pool, self.in_use = pool, []

    def _maybe_fail(self):  # runs at the start of every call
        self.in_use.append(self.pool.checkedout())


def test_no_database_connection_is_held_during_the_calls(pooled):  # noqa: F811
    real, factory = pooled
    people_info.reset()
    with factory() as db:
        movie_id = add_movie(db, "Inception", tmdb_id=FILM).id
        db.commit()
    spy = PoolSpy(
        real.pool, credits_by_id={FILM: {"cast": []}}, people_by_id={LEO: someone(credit(FILM), credit(9, "Other"))}
    )
    use(spy)
    assert TestClient(app).get(f"/movies/{movie_id}/cast").status_code == 200
    assert TestClient(app).get(f"/people/{LEO}/films").status_code == 200
    assert spy.in_use == [0, 0] and real.pool.checkedout() == 0


def test_the_client_asks_the_right_urls():
    real, seen = make_client(httpx.Response(200, json={}), httpx.Response(200, json={}))
    real.movie_credits(FILM)
    real.person(LEO)
    assert [r.url.path for r in seen] == [f"/3/movie/{FILM}/credits", f"/3/person/{LEO}"]
    assert seen[1].url.params["append_to_response"] == "movie_credits"
    assert all("secret-token" not in str(r.url) for r in seen)


def test_refused_films_do_not_cause_a_query_per_film(client, db, engine, monkeypatch):
    for i in range(1, 20):
        add_movie(db, f"F{i}", tmdb_id=i, genres=["Drama"])
    monkeypatch.setattr(catalog_fill, "MAX_FILMS", -5)
    statements = []
    listener = lambda *args: statements.append(args[2])  # noqa: E731
    event.listen(engine, "before_cursor_execute", listener)
    try:
        assert len(films_from(client, *[credit(i) for i in range(1, 21)])) == 20
    finally:
        event.remove(engine, "before_cursor_execute", listener)
    assert sum("FROM movies" in s for s in statements) == 2


def test_little_known_films_stay_off_the_lists_by_date(client):
    films_from(client, credit(1, "Known", popularity=5), credit(2, "Obscure", popularity=0.6))
    films = client.get("/movies?sort=newest").json()["items"]
    assert [m["title"] for m in films] == ["Known"]
    assert client.get("/movies?q=Obscure").json()["total"] == 1
