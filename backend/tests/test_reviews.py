"""Reviews: anyone reads, only the author edits or deletes; cursor pages."""

from datetime import UTC, datetime, timedelta

from app.models import Review, User
from tests.test_movies import add_movie
from tests.test_watchlist import sign_up


def post(client, movie_id, headers, body="A tense, beautiful film."):
    return client.post(f"/movies/{movie_id}/reviews", json={"body": body}, headers=headers)


def test_post_and_read_a_review_with_the_authors_rating(client, db):
    alice = sign_up(client, "alice")
    movie = add_movie(db)
    client.put(f"/movies/{movie.id}/rating", json={"rating": 9}, headers=alice)

    created = post(client, movie.id, alice, "  Loved it.  ")
    assert created.status_code == 201
    assert created.json()["body"] == "Loved it."  # trimmed

    page = client.get(f"/movies/{movie.id}/reviews").json()  # no sign-in needed to read
    assert page["total"] == 1 and page["next_cursor"] is None
    review = page["items"][0]
    assert review["username"] == "alice" and review["author_rating"] == 9


def test_one_review_per_film(client, db):
    alice = sign_up(client, "alice")
    movie = add_movie(db)
    assert post(client, movie.id, alice).status_code == 201
    assert post(client, movie.id, alice).status_code == 409


def test_review_body_is_validated(client, db):
    alice = sign_up(client, "alice")
    movie = add_movie(db)
    assert post(client, movie.id, alice, "   ").status_code == 422
    assert post(client, movie.id, alice, "x" * 5001).status_code == 422
    assert post(client, movie.id, None).status_code == 401
    assert post(client, 999999, alice).status_code == 404


def test_user_b_cannot_edit_or_delete_user_as_review(client, db):
    alice, bob = sign_up(client, "alice"), sign_up(client, "bob")
    movie = add_movie(db)
    review_id = post(client, movie.id, alice).json()["id"]

    assert client.patch(f"/reviews/{review_id}", json={"body": "hacked"}, headers=bob).status_code == 403
    assert client.delete(f"/reviews/{review_id}", headers=bob).status_code == 403
    assert client.get(f"/movies/{movie.id}/reviews").json()["items"][0]["body"] == "A tense, beautiful film."

    edited = client.patch(f"/reviews/{review_id}", json={"body": "Even better twice."}, headers=alice)
    assert edited.status_code == 200 and edited.json()["body"] == "Even better twice."
    assert client.delete(f"/reviews/{review_id}", headers=alice).status_code == 204
    assert client.get(f"/movies/{movie.id}/reviews").json()["total"] == 0
    assert client.patch(f"/reviews/{review_id}", json={"body": "x"}, headers=alice).status_code == 404


def test_cursor_pages_cover_every_review_once_newest_first(client, db):
    movie = add_movie(db)
    start = datetime(2026, 1, 1, tzinfo=UTC)
    for i in range(7):
        user = User(username=f"user{i}", email=f"u{i}@example.com", password_hash="x")
        db.add(user)
        db.flush()
        # Two pairs share a timestamp: the id tiebreaker must still give a
        # stable order with nothing skipped or repeated.
        db.add(
            Review(user_id=user.id, movie_id=movie.id, body=f"review {i}", created_at=start + timedelta(hours=i // 2))
        )
    db.flush()
    # The trigger changed movies.review_count inside Postgres; the test's
    # shared session still holds the old Movie object. (Real requests get a
    # fresh session each, so they always read the new value.)
    db.expire_all()

    seen, cursor = [], None
    while True:
        params = {"limit": 3} | ({"cursor": cursor} if cursor else {})
        page = client.get(f"/movies/{movie.id}/reviews", params=params).json()
        seen += [r["body"] for r in page["items"]]
        cursor = page["next_cursor"]
        if cursor is None:
            break
    assert len(seen) == 7 and len(set(seen)) == 7
    assert seen[0] == "review 6" and seen[-1] in ("review 0", "review 1")
    assert page["total"] == 7


def test_bad_cursor_is_400(client, db):
    movie = add_movie(db)
    assert client.get(f"/movies/{movie.id}/reviews", params={"cursor": "nonsense!"}).status_code == 400
