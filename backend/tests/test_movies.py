"""Tests for the movie endpoints (app/routers/movies.py).

Each test builds the few rows it needs, so what it checks is visible right
there, and the real TMDB data can change without breaking anything.
"""

from datetime import date, timedelta

import pytest

from app.models import Genre, Movie, MovieGenre

TODAY = date.today()
_next_tmdb_id = iter(range(1, 1_000_000))


def add_movie(db, title="Film", genres=(), **columns) -> Movie:
    """Factory: insert one film (and its genre links) with sensible defaults."""
    columns.setdefault("release_date", date(2020, 1, 1))
    columns.setdefault("release_year", columns["release_date"].year if columns["release_date"] else None)
    columns.setdefault("popularity", 10.0)
    columns.setdefault("vote_average", 7.0)
    columns.setdefault("vote_count", 1000)
    columns.setdefault("tmdb_id", next(_next_tmdb_id))
    movie = Movie(title=title, **columns)
    db.add(movie)
    db.flush()  # sends the INSERT so movie.id exists (no commit)
    for name in genres:
        genre = db.query(Genre).filter_by(name=name).one_or_none() or Genre(name=name)
        db.add(genre)
        db.flush()
        db.add(MovieGenre(movie_id=movie.id, genre_id=genre.id))
    db.flush()
    return movie


def titles(response) -> list[str]:
    assert response.status_code == 200, response.text
    return [m["title"] for m in response.json()["items"]]


# ---------- GET /movies: paging and sorting ----------


def test_empty_database_returns_an_empty_page(client):
    body = client.get("/movies").json()
    assert body == {"items": [], "total": 0, "limit": 20, "offset": 0}


def test_default_sort_is_most_popular_first(client, db):
    add_movie(db, "Quiet", popularity=1)
    add_movie(db, "Huge", popularity=100)
    add_movie(db, "Medium", popularity=50)
    assert titles(client.get("/movies")) == ["Huge", "Medium", "Quiet"]


def test_pages_do_not_overlap_and_total_counts_everything(client, db):
    for i in range(5):
        add_movie(db, f"Film {i}", popularity=7)  # all tied: id must break ties
    first = client.get("/movies?limit=2&offset=0").json()
    second = client.get("/movies?limit=2&offset=2").json()
    last = client.get("/movies?limit=2&offset=4").json()

    assert first["total"] == second["total"] == 5
    seen = [m["id"] for page in (first, second, last) for m in page["items"]]
    assert len(seen) == len(set(seen)) == 5


@pytest.mark.parametrize(
    "query",
    ["sort=banana", "limit=0", "limit=101", "offset=-1", "year_from=1800", "min_rating=11"],
)
def test_invalid_query_parameters_are_rejected(client, query):
    assert client.get(f"/movies?{query}").status_code == 422


def test_top_rated_ignores_films_with_few_votes(client, db):
    add_movie(db, "Two fans", vote_average=10.0, vote_count=2)
    add_movie(db, "Classic", vote_average=8.7, vote_count=30_000)
    add_movie(db, "Good", vote_average=7.5, vote_count=5_000)
    assert titles(client.get("/movies?sort=top_rated")) == ["Classic", "Good"]


def test_newest_hides_unreleased_films_and_upcoming_shows_only_them(client, db):
    add_movie(db, "Old", release_date=date(1999, 5, 1))
    add_movie(db, "Recent", release_date=TODAY - timedelta(days=3))
    add_movie(db, "Soon", release_date=TODAY + timedelta(days=10))
    add_movie(db, "Later", release_date=TODAY + timedelta(days=90))

    assert titles(client.get("/movies?sort=newest")) == ["Recent", "Old"]
    assert titles(client.get("/movies?sort=upcoming")) == ["Soon", "Later"]


def test_unrated_films_sort_last_not_first(client, db):
    add_movie(db, "Unrated", vote_average=None, vote_count=0, popularity=None)
    add_movie(db, "Rated", popularity=5)
    assert titles(client.get("/movies")) == ["Rated", "Unrated"]


# ---------- GET /movies: search and filters ----------


def test_search_matches_part_of_the_title_ignoring_case(client, db):
    add_movie(db, "Dune: Part Two")
    add_movie(db, "Dune")
    add_movie(db, "Arrival")
    assert sorted(titles(client.get("/movies?q=DUNE"))) == ["Dune", "Dune: Part Two"]


def test_search_treats_percent_and_underscore_as_plain_text(client, db):
    add_movie(db, "100% Wolf")
    add_movie(db, "Room 1000")
    # Unescaped, "%" would match every title and "_" any one character.
    assert titles(client.get("/movies?q=%25")) == ["100% Wolf"]
    assert titles(client.get("/movies?q=_")) == []


def test_search_also_matches_director_and_cast(client, db):
    add_movie(db, "Heat", director="Michael Mann", top_cast=["Al Pacino", "Robert De Niro"])
    add_movie(db, "Collateral", director="Michael Mann", top_cast=["Tom Cruise"])
    add_movie(db, "Top Gun", director="Tony Scott", top_cast=["Tom Cruise"])
    assert sorted(titles(client.get("/movies?q=mann"))) == ["Collateral", "Heat"]
    assert sorted(titles(client.get("/movies?q=tom cruise"))) == ["Collateral", "Top Gun"]
    assert titles(client.get("/movies?q=pacino")) == ["Heat"]


def test_genre_filter_ignores_case_and_lists_each_film_once(client, db):
    add_movie(db, "Heat", genres=["Crime", "Drama"])
    add_movie(db, "Up", genres=["Animation"])
    body = client.get("/movies?genre=drama").json()
    assert [m["title"] for m in body["items"]] == ["Heat"]
    assert body["total"] == 1


def test_year_range_and_min_rating_combine(client, db):
    add_movie(db, "Too old", release_date=date(1995, 1, 1), vote_average=9)
    add_movie(db, "Too weak", release_date=date(2005, 1, 1), vote_average=5)
    add_movie(db, "Match", release_date=date(2005, 1, 1), vote_average=8)
    response = client.get("/movies?year_from=2000&year_to=2009&min_rating=7")
    assert titles(response) == ["Match"]


# ---------- GET /movies/{id} and GET /genres ----------


def test_get_movie_returns_it_with_genre_names(client, db):
    movie = add_movie(db, "Heat", genres=["Drama", "Crime"])
    body = client.get(f"/movies/{movie.id}").json()
    assert body["title"] == "Heat"
    assert body["genres"] == ["Crime", "Drama"]  # A to Z
    assert body["release_date"] == "2020-01-01"


def test_get_movie_includes_credits_and_trailer(client, db):
    movie = add_movie(
        db,
        "Inception",
        director="Christopher Nolan",
        top_cast=["Leonardo DiCaprio", "Elliot Page"],
        trailer_key="abc123",
        tagline="Dream big.",
    )
    body = client.get(f"/movies/{movie.id}").json()
    assert body["director"] == "Christopher Nolan"
    assert body["top_cast"] == ["Leonardo DiCaprio", "Elliot Page"]  # order kept
    assert (body["trailer_key"], body["tagline"]) == ("abc123", "Dream big.")


def test_missing_credits_come_back_as_null_and_empty_list(client, db):
    body = client.get(f"/movies/{add_movie(db).id}").json()
    assert body["director"] is None and body["trailer_key"] is None
    assert body["top_cast"] == []  # the database default, never null


def test_get_missing_movie_is_404(client):
    response = client.get("/movies/999999")
    assert response.status_code == 404
    assert response.json() == {"detail": "Movie not found"}


def test_similar_films_share_the_most_genres_first(client, db):
    source = add_movie(db, "Source", genres=["Action", "Crime", "Drama"])
    add_movie(db, "Two shared", genres=["Crime", "Drama"], popularity=1)
    add_movie(db, "One shared, popular", genres=["Action"], popularity=99)
    add_movie(db, "One shared", genres=["Drama"], popularity=5)
    add_movie(db, "Nothing shared", genres=["Animation"])

    similar = [m["title"] for m in client.get(f"/movies/{source.id}/similar").json()]
    # Overlap decides first, popularity breaks ties; the film itself is excluded.
    assert similar == ["Two shared", "One shared, popular", "One shared"]


def test_similar_for_a_missing_movie_is_404(client):
    assert client.get("/movies/999999/similar").status_code == 404


def test_genres_are_listed_a_to_z(client, db):
    add_movie(db, "A", genres=["Zombie", "Anime"])  # besides the ones a migration adds
    names = client.get("/genres").json()
    assert names == sorted(names, key=str.lower)  # like the database: "Thriller" before "TV Movie"
    assert {"Action", "Anime", "Western", "Zombie"} <= set(names)
