"""Search across all of TMDB, and full details on first view.

The real TMDB is replaced by FakeTMDB (tests/conftest.py), so these tests
are fast, work offline and can simulate TMDB failing.
"""

import pytest

from app import ratelimit
from app.catalog_fill import EVERYONE, SEARCHES_A_DAY
from app.models import Genre, Movie
from tests.conftest import FakeTMDB
from tests.test_movies import add_movie, titles


def summary(tmdb_id, title, **extra):
    """A TMDB search result, as /search/movie returns it."""
    return {
        "id": tmdb_id,
        "title": title,
        "overview": f"About {title}.",
        "release_date": "1999-03-31",
        "poster_path": f"/{tmdb_id}.jpg",
        "backdrop_path": None,
        "popularity": 5.0,
        "vote_average": 7.9,
        "vote_count": 900,
        "genre_ids": [878],
        "adult": False,
        **extra,
    }


def details(tmdb_id, title):
    """A TMDB /movie/{id}?append_to_response=credits,videos response."""
    return {
        **summary(tmdb_id, title),
        "runtime": 136,
        "tagline": "Free your mind.",
        "genres": [{"id": 878, "name": "Science Fiction"}, {"id": 28, "name": "Action"}],
        "credits": {"cast": [{"name": "Keanu Reeves"}], "crew": [{"name": "Lana Wachowski", "job": "Director"}]},
        "videos": {"results": [{"site": "YouTube", "type": "Trailer", "key": "vKQi3bBA1y8", "official": True}]},
    }


@pytest.fixture
def genres(db):
    """Already there: a migration fills the genres table."""
    assert db.query(Genre).filter_by(tmdb_id=878).one().name == "Science Fiction"


@pytest.fixture
def tmdb():
    return FakeTMDB(
        search_results={"matrix": [summary(603, "The Matrix"), summary(604, "The Matrix Reloaded")]},
        details_by_id={603: details(603, "The Matrix")},
    )


def test_search_finds_films_we_did_not_have_yet(client, db, tmdb, genres):
    body = client.get("/movies?q=matrix").json()

    assert body["total"] == 2
    assert {m["title"] for m in body["items"]} == {"The Matrix", "The Matrix Reloaded"}
    first = next(m for m in body["items"] if m["tmdb_id"] == 603)
    assert first["genres"] == ["Science Fiction"]  # mapped from TMDB's genre id
    assert db.query(Movie).count() == 2  # saved: the next search is local


def test_the_same_search_asks_tmdb_only_once(client, tmdb, genres):
    client.get("/movies?q=matrix")
    client.get("/movies?q=Matrix ")  # same query, different case and spacing
    client.get("/movies?q=matrix&offset=20")  # later pages never ask TMDB
    assert tmdb.calls == [("search", "matrix")]


def test_a_tmdb_summary_does_not_erase_details_we_have(client, db, tmdb, genres):
    add_movie(db, "The Matrix", tmdb_id=603, director="Lana Wachowski", runtime_minutes=136)
    client.get("/movies?q=matrix")
    film = db.query(Movie).filter_by(tmdb_id=603).one()
    db.refresh(film)
    assert (film.director, film.runtime_minutes) == ("Lana Wachowski", 136)


def test_exact_title_match_comes_first(client, db):
    add_movie(db, "Upgrade", popularity=90)
    add_movie(db, "Up", popularity=10)
    assert titles(client.get("/movies?q=up"))[0] == "Up"


def test_opening_a_summary_only_film_loads_its_details_once(client, db, tmdb, genres):
    client.get("/movies?q=matrix")
    movie_id = db.query(Movie).filter_by(tmdb_id=603).one().id

    body = client.get(f"/movies/{movie_id}").json()
    assert body["director"] == "Lana Wachowski"
    assert body["runtime_minutes"] == 136
    assert body["trailer_key"] == "vKQi3bBA1y8"
    assert body["genres"] == ["Action", "Science Fiction"]  # full list replaces the summary's

    client.get(f"/movies/{movie_id}")  # second view: served from our database
    assert tmdb.calls.count(("details", 603)) == 1


def test_film_removed_from_tmdb_still_shows_its_summary(client, db, tmdb, genres):
    client.get("/movies?q=matrix")
    reloaded = db.query(Movie).filter_by(tmdb_id=604).one()  # FakeTMDB has no details: 404
    body = client.get(f"/movies/{reloaded.id}").json()
    assert body["title"] == "The Matrix Reloaded"
    assert body["director"] is None


@pytest.mark.parametrize("tmdb", [FakeTMDB(fail=True)])
def test_search_still_works_when_tmdb_is_down(client, db, tmdb):
    add_movie(db, "The Matrix")
    response = client.get("/movies?q=matrix")
    assert response.status_code == 200
    assert titles(response) == ["The Matrix"]


def test_without_tmdb_search_uses_only_our_database(client, db):
    add_movie(db, "Arrival")
    assert titles(client.get("/movies?q=arrival")) == ["Arrival"]


def test_new_searches_have_a_daily_limit_for_everyone_together(client, db, tmdb, genres, monkeypatch):
    monkeypatch.setattr("app.catalog_fill.SEARCHES_A_DAY", ratelimit.Limit("tmdb:searches", 1, 86400))
    client.get("/movies?q=nothing here")
    body = client.get("/movies?q=matrix")
    assert body.status_code == 200 and body.json()["total"] == 0
    assert tmdb.calls == [("search", "nothing here")]
    # A refused search leaves the hourly budget to film details and providers.
    assert ratelimit.count(db, EVERYONE, "total") == 1


def test_one_address_cannot_use_up_the_searches_of_the_day(client, db, tmdb, genres, monkeypatch):
    monkeypatch.setattr("app.catalog_fill.SEARCHES_PER_IP", ratelimit.Limit("tmdb:searches:ip", 1, 86400))
    client.get("/movies?q=first one")
    client.get("/movies?q=matrix")
    assert tmdb.calls == [("search", "first one")]
    assert ratelimit.count(db, SEARCHES_A_DAY, "total") == 1


def test_a_full_catalogue_stops_growing_but_is_still_searched(client, db, tmdb, genres, monkeypatch):
    monkeypatch.setattr("app.catalog_fill.MAX_FILMS", -2)  # Postgres estimates -1 for a new table
    add_movie(db, "Matrix Fans")
    assert titles(client.get("/movies?q=matrix")) == ["Matrix Fans"]
    assert tmdb.calls == []
