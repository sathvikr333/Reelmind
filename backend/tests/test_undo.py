"""Undo puts back exactly what was deleted, once, for its owner, for a while."""

from datetime import timedelta

import pytest
from sqlalchemy import func, select, update

from app import housekeeping
from app.models import DeletedItem, DiaryEntry, Movie, Review, WatchlistItem
from tests.helpers_tdd import auth, make_user
from tests.test_movies import add_movie


@pytest.fixture
def alice(db):
    return make_user(db, "alice")


@pytest.fixture
def film(db):
    return add_movie(db, "Heat")


def snapshot(db, model):
    db.expire_all()
    return [{c.key: getattr(r, c.key) for c in model.__table__.columns} for r in db.scalars(select(model))]


def back(client, user, response):
    return client.post(f"/me/undo/{response.headers['X-Undo-Id']}", headers=auth(user))


@pytest.mark.parametrize("model", [Review, DiaryEntry, WatchlistItem])
def test_the_same_row_returns(client, db, alice, film, model):
    db.add(
        {
            Review: lambda: Review(user_id=alice.id, movie_id=film.id, body="Great", has_spoilers=True),
            DiaryEntry: lambda: DiaryEntry(user_id=alice.id, movie_id=film.id, watched_on=func.current_date() - 3),
            WatchlistItem: lambda: WatchlistItem(user_id=alice.id, movie_id=film.id),
        }[model]()
    )
    db.commit()
    before = snapshot(db, model)
    row_id = before[0]["id"]
    path = {Review: f"/reviews/{row_id}", DiaryEntry: f"/me/diary/{row_id}", WatchlistItem: f"/me/watchlist/{film.id}"}
    gone = client.delete(path[model], headers=auth(alice))
    assert gone.status_code == 204 and snapshot(db, model) == []
    assert back(client, alice, gone).status_code == 204
    assert snapshot(db, model) == before
    if model is Review:  # the counters followed
        assert db.scalar(select(Movie.review_count)) == 1
    assert back(client, alice, gone).status_code == 404  # used up


def delete_review(client, db, alice, film):
    db.add(Review(user_id=alice.id, movie_id=film.id, body="Great"))
    db.commit()
    return client.delete(f"/reviews/{db.scalar(select(Review.id))}", headers=auth(alice))


def test_nobody_else_can_use_it(client, db, alice, film):
    bob = make_user(db, "bob")
    gone = delete_review(client, db, alice, film)
    assert back(client, bob, gone).status_code == 404
    assert client.post(f"/me/undo/{gone.headers['X-Undo-Id']}").status_code == 401
    assert back(client, alice, gone).status_code == 204


def test_a_newer_review_is_not_overwritten(client, db, alice, film):
    gone = delete_review(client, db, alice, film)
    client.post(f"/movies/{film.id}/reviews", headers=auth(alice), json={"body": "Second thoughts"})
    answer = back(client, alice, gone)
    assert answer.status_code == 409 and answer.json()["code"] == "undo_newer"
    assert [r["body"] for r in snapshot(db, Review)] == ["Second thoughts"]


def test_not_for_ever(client, db, alice, film):
    gone = delete_review(client, db, alice, film)
    db.execute(update(DeletedItem).values(deleted_at=func.now() - timedelta(minutes=6)))
    db.commit()
    assert back(client, alice, gone).status_code == 404
    housekeeping.clean(db)
    assert db.scalar(select(func.count()).select_from(DeletedItem)) == 0


def test_removing_a_film_that_is_not_saved_offers_no_undo(client, alice, film):
    assert "X-Undo-Id" not in client.delete(f"/me/watchlist/{film.id}", headers=auth(alice)).headers
