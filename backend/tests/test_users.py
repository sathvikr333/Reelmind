"""Public profiles and stats, checked against numbers worked out by hand."""

from datetime import date

from app.stats import _months
from tests.test_movies import add_movie
from tests.test_watchlist import sign_up


def setup_alice(client, db):
    """Alice's history (the expected numbers below are counted by hand):

    Heat     170 min  Crime, Drama   watched 2025-06-01, 2026-01-10, 2026-03-05  rated 9
    Up        96 min  Animation      watched 2026-03-20                          rated 6
    Mystery  no time  Drama          watched 2025-12-31
    """
    alice = sign_up(client, "alice")
    heat = add_movie(db, "Heat", genres=["Crime", "Drama"], runtime_minutes=170)
    up = add_movie(db, "Up", genres=["Animation"], runtime_minutes=96)
    mystery = add_movie(db, "Mystery", genres=["Drama"], runtime_minutes=None)
    for movie, day in (
        (heat, "2025-06-01"),
        (heat, "2026-01-10"),
        (heat, "2026-03-05"),
        (up, "2026-03-20"),
        (mystery, "2025-12-31"),
    ):
        assert (
            client.post("/me/diary", json={"movie_id": movie.id, "watched_on": day}, headers=alice).status_code == 201
        )
    client.put(f"/movies/{heat.id}/rating", json={"rating": 9}, headers=alice)
    client.put(f"/movies/{up.id}/rating", json={"rating": 6}, headers=alice)
    client.post(f"/movies/{heat.id}/reviews", json={"body": "Still the best diner scene."}, headers=alice)
    return alice


def test_stats_all_time(client, db):
    setup_alice(client, db)
    s = client.get("/users/alice/stats").json()
    assert s["year"] is None
    assert (s["films_watched"], s["diary_entries"], s["rewatches"]) == (3, 5, 2)
    assert s["watch_minutes"] == 170 * 3 + 96 and s["entries_without_runtime"] == 1
    assert (s["ratings_count"], s["average_rating"], s["reviews_count"]) == (2, 7.5, 1)
    assert s["rating_distribution"][8] == 1 and s["rating_distribution"][5] == 1 and sum(s["rating_distribution"]) == 2
    assert s["top_genres"][0] == {"genre": "Drama", "films": 2}  # Heat + Mystery, each film once
    assert s["per_year"] == [{"year": 2026, "entries": 3, "films": 2}, {"year": 2025, "entries": 2, "films": 2}]
    assert len(s["per_month"]) == 12


def test_stats_for_one_year(client, db):
    setup_alice(client, db)
    s = client.get("/users/alice/stats", params={"year": 2026}).json()
    # Both 2026 Heat watches are rewatches: the first watch was in 2025.
    assert (s["films_watched"], s["diary_entries"], s["rewatches"]) == (2, 3, 2)
    assert s["watch_minutes"] == 170 * 2 + 96 and s["entries_without_runtime"] == 0
    assert [g["genre"] for g in s["top_genres"]] == ["Animation", "Crime", "Drama"]  # ties sorted by name
    months = {m["month"]: m["entries"] for m in s["per_month"]}
    assert list(months)[0] == "2026-01" and list(months)[-1] == "2026-12"
    assert months["2026-01"] == 1 and months["2026-03"] == 2 and sum(months.values()) == 3


def test_last_12_months_labels():
    assert _months(None, date(2026, 3, 15)) == [
        "2025-04",
        "2025-05",
        "2025-06",
        "2025-07",
        "2025-08",
        "2025-09",
        "2025-10",
        "2025-11",
        "2025-12",
        "2026-01",
        "2026-02",
        "2026-03",
    ]


def test_empty_user_stats(client):
    sign_up(client, "newbie")
    s = client.get("/users/newbie/stats").json()
    assert (s["films_watched"], s["watch_minutes"], s["average_rating"]) == (0, 0, None)
    assert s["top_genres"] == [] and s["per_year"] == []


def test_profile_is_public_without_email_and_editable_by_owner(client, db):
    alice = setup_alice(client, db)
    heat_id = client.get("/movies", params={"q": "Heat"}).json()["items"][0]["id"]
    client.put(f"/me/watchlist/{heat_id}", headers=alice)

    p = client.get("/users/Alice").json()  # case-insensitive lookup
    assert p["username"] == "alice" and "email" not in p
    # Watchlists and connections start closed, so a visitor gets null, not a number.
    assert p["counts"] == {
        "films_watched": 3,
        "diary_entries": 5,
        "ratings": 2,
        "reviews": 1,
        "watchlist": None,
        "connections": None,
    }
    assert client.get("/users/alice", headers=alice).json()["counts"]["watchlist"] == 1  # the owner sees it

    edited = client.patch("/users/me", json={"display_name": "  Alice L.  ", "bio": "Heist films."}, headers=alice)
    assert edited.status_code == 200
    p = client.get("/users/alice").json()
    assert (p["display_name"], p["bio"]) == ("Alice L.", "Heist films.")
    # Only the fields sent change; "" clears.
    client.patch("/users/me", json={"bio": ""}, headers=alice)
    p = client.get("/users/alice").json()
    assert (p["display_name"], p["bio"]) == ("Alice L.", None)

    assert client.patch("/users/me", json={"bio": "x" * 301}, headers=alice).status_code == 422
    assert client.patch("/users/me", json={"bio": "hi"}).status_code == 401
    assert client.get("/users/nobody_here").status_code == 404


def test_user_reviews_list_their_films(client, db):
    setup_alice(client, db)
    page = client.get("/users/alice/reviews").json()
    assert len(page["items"]) == 1 and page["next_cursor"] is None
    item = page["items"][0]
    assert item["movie"]["title"] == "Heat" and item["author_rating"] == 9


def test_usernames_are_unique_ignoring_case_in_the_database(db):
    """Even if the API check were bypassed, the index refuses "ALICE"."""
    import pytest
    from sqlalchemy.exc import IntegrityError

    from app.models import User

    db.add(User(username="alice", email="a@example.com", password_hash="x"))
    db.flush()
    db.add(User(username="ALICE", email="b@example.com", password_hash="x"))
    with pytest.raises(IntegrityError):
        db.flush()
