"""Helpers shared by the independent test files.

Users are written straight into the database and given a signed access token,
so tests that are not about passwords don't pay for Argon2. Where a password is
needed, `cheap_hashing` lowers the Argon2 cost inside the test only.
"""

from datetime import date, timedelta

import pytest
from argon2 import PasswordHasher

from app import security
from app.models import Connection, DiaryEntry, Rating, Review, User, WatchlistItem

PASSWORD = "correct horse battery"
_CHEAP = PasswordHasher(time_cost=1, memory_cost=8, parallelism=1)


@pytest.fixture(autouse=True)
def cheap_hashing(monkeypatch):
    monkeypatch.setattr(security, "_hasher", _CHEAP)
    monkeypatch.setattr(security, "_DUMMY_HASH", _CHEAP.hash("not-a-real-password"))


def make_user(db, name, password=None, **columns) -> User:
    user = User(
        username=name,
        email=f"{name}@example.com",
        password_hash=_CHEAP.hash(password) if password else "unusable",
        **columns,
    )
    db.add(user)
    db.commit()
    return user


def auth(user) -> dict:
    return {"Authorization": f"Bearer {security.create_access_token(user.id, user.token_version)}"}


def connect(db, a, b, status="accepted", requested_by=None, **columns) -> None:
    low, high = sorted((a.id, b.id))
    db.add(
        Connection(user_low_id=low, user_high_id=high, requested_by=(requested_by or a).id, status=status, **columns)
    )
    db.commit()


def add_activity(db, user, movie, *, rating=8, review="Loved it", watched_on=None, watchlist=True) -> None:
    # Recent, whenever the tests run: the statistics show the last 12 months.
    watched_on = watched_on or date.today() - timedelta(days=3)
    db.add(Rating(user_id=user.id, movie_id=movie.id, rating=rating))
    db.add(Review(user_id=user.id, movie_id=movie.id, body=review))
    db.add(DiaryEntry(user_id=user.id, movie_id=movie.id, watched_on=watched_on))
    if watchlist:
        db.add(WatchlistItem(user_id=user.id, movie_id=movie.id))
    db.commit()
