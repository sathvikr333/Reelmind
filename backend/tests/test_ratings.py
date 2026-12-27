"""Ratings and reactions, and the trigger-maintained counters on movies."""

from sqlalchemy import text

from app.models import Movie, User
from tests.test_movies import add_movie
from tests.test_watchlist import sign_up


def test_rating_needs_sign_in(client, db):
    movie = add_movie(db)
    assert client.put(f"/movies/{movie.id}/rating", json={"rating": 8}).status_code == 401


def test_two_users_rate_and_the_average_is_right(client, db):
    alice, bob = sign_up(client, "alice"), sign_up(client, "bob")
    movie = add_movie(db, "Heat")

    assert client.put(f"/movies/{movie.id}/rating", json={"rating": 8}, headers=alice).json()["rating_count"] == 1
    stats = client.put(f"/movies/{movie.id}/rating", json={"rating": 5}, headers=bob).json()
    assert stats["rating_count"] == 2 and stats["rating_avg"] == 6.5

    # Changing a rating updates it in place: still 2 ratings, new average.
    stats = client.put(f"/movies/{movie.id}/rating", json={"rating": 10}, headers=bob).json()
    assert stats["rating_count"] == 2 and stats["rating_avg"] == 9.0

    film = client.get(f"/movies/{movie.id}").json()
    assert film["rating_avg"] == 9.0 and film["rating_count"] == 2

    stats = client.delete(f"/movies/{movie.id}/rating", headers=alice).json()
    assert stats["rating_count"] == 1 and stats["rating_avg"] == 10.0


def test_same_rating_twice_and_deleting_twice_are_harmless(client, db):
    alice = sign_up(client, "alice")
    movie = add_movie(db)
    for _ in range(2):
        assert client.put(f"/movies/{movie.id}/rating", json={"rating": 7}, headers=alice).json()["rating_count"] == 1
    for _ in range(2):
        assert client.delete(f"/movies/{movie.id}/rating", headers=alice).json()["rating_count"] == 0


def test_rating_must_be_a_whole_number_from_1_to_10(client, db):
    alice = sign_up(client, "alice")
    movie = add_movie(db)
    for bad in (0, 11, 7.5, "8", None):
        response = client.put(f"/movies/{movie.id}/rating", json={"rating": bad}, headers=alice)
        assert response.status_code == 422, bad
    assert client.put("/movies/999999/rating", json={"rating": 5}, headers=alice).status_code == 404


def test_histogram_counts_each_score(client, db):
    movie = add_movie(db)
    for name, score in (("ann", 8), ("ben", 8), ("cat", 3)):
        client.put(f"/movies/{movie.id}/rating", json={"rating": score}, headers=sign_up(client, name))
    counts = client.get(f"/movies/{movie.id}/ratings").json()["counts"]
    assert counts[7] == 2 and counts[2] == 1 and sum(counts) == 3


def test_like_dislike_switch_and_remove(client, db):
    alice, bob = sign_up(client, "alice"), sign_up(client, "bob")
    movie = add_movie(db)

    client.put(f"/movies/{movie.id}/reaction", json={"value": "like"}, headers=alice)
    stats = client.put(f"/movies/{movie.id}/reaction", json={"value": "like"}, headers=bob).json()
    assert (stats["like_count"], stats["dislike_count"]) == (2, 0)

    # Switching moves the vote: one row per user per film, never two.
    stats = client.put(f"/movies/{movie.id}/reaction", json={"value": "dislike"}, headers=bob).json()
    assert (stats["like_count"], stats["dislike_count"]) == (1, 1)

    stats = client.delete(f"/movies/{movie.id}/reaction", headers=alice).json()
    assert (stats["like_count"], stats["dislike_count"]) == (0, 1)
    assert client.put(f"/movies/{movie.id}/reaction", json={"value": "love"}, headers=alice).status_code == 422


def test_my_state_shows_only_my_own_rating_reaction_and_review(client, db):
    alice, bob = sign_up(client, "alice"), sign_up(client, "bob")
    movie = add_movie(db)
    client.put(f"/movies/{movie.id}/rating", json={"rating": 9}, headers=alice)
    client.put(f"/movies/{movie.id}/reaction", json={"value": "like"}, headers=alice)
    client.post(f"/movies/{movie.id}/reviews", json={"body": "Great."}, headers=alice)

    mine = client.get(f"/movies/{movie.id}/me", headers=alice).json()
    assert mine["rating"] == 9 and mine["reaction"] == "like" and mine["review"]["body"] == "Great."
    assert client.get(f"/movies/{movie.id}/me", headers=bob).json() == {
        "rating": None,
        "reaction": None,
        "review": None,
        "times_watched": 0,
        "last_watched_on": None,
    }


def test_deleting_an_account_also_fixes_the_counters(client, db):
    """The reason the counters live in triggers: ON DELETE CASCADE removes a
    deleted user's ratings without any Python code running."""
    alice, bob = sign_up(client, "alice"), sign_up(client, "bob")
    movie = add_movie(db)
    client.put(f"/movies/{movie.id}/rating", json={"rating": 2}, headers=alice)
    client.put(f"/movies/{movie.id}/rating", json={"rating": 8}, headers=bob)
    client.put(f"/movies/{movie.id}/reaction", json={"value": "dislike"}, headers=alice)
    client.post(f"/movies/{movie.id}/reviews", json={"body": "Meh."}, headers=alice)

    db.execute(text("DELETE FROM users WHERE username = 'alice'"))
    db.expire_all()
    film = db.get(Movie, movie.id)
    assert (film.rating_count, film.rating_sum, film.review_count, film.dislike_count) == (1, 8, 0, 0)
    assert db.query(User).count() == 1
