"""Staging: made-up people only, and no way to mix it up with production."""

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select

from app.config import Settings
from app.models import Review, User
from scripts import _target, seed_demo
from tests.helpers_tdd import make_user
from tests.test_movies import add_movie


def test_demo_members_replace_only_themselves(client, db):
    for n in range(25):
        add_movie(db, f"Film {n}")
    for _ in range(2):
        assert seed_demo.seed(db, "a password")["members"] == 6
    body = {"email": f"asha{seed_demo.DOMAIN}", "password": "a password"}
    assert client.post("/auth/login", json=body).status_code == 200
    assert db.scalar(select(func.count()).select_from(User)) == 6 and db.scalar(select(func.count(Review.id))) == 36


def test_a_database_with_one_real_member_is_left_alone(db):
    make_user(db, "alice")
    with pytest.raises(SystemExit, match="1 members"):
        seed_demo.seed(db, "a password")
    assert db.scalar(select(User.username)) == "alice"


def test_not_into_production(monkeypatch):
    monkeypatch.setattr("sys.argv", ["x", "--target", "production"])
    with pytest.raises(SystemExit, match="production"):
        seed_demo.main()


def test_staging_may_not_be_productions_database(monkeypatch):
    address = "postgresql://u:p@db.example.com/reelmind"
    monkeypatch.setenv("REELMIND_STAGING_DATABASE_URL", address)
    assert _target.resolve_target("staging", "db.example.com").host == "db.example.com"
    monkeypatch.setenv("REELMIND_REMOTE_DATABASE_URL", address.replace("u:p", "x:y"))
    with pytest.raises(SystemExit, match="same database"):
        _target.resolve_target("staging", "db.example.com")


def test_staging_never_sends_real_email():
    common = {"database_url": "postgresql://localhost/x", "jwt_secret": "x" * 40, "cookie_secure": True}
    brevo = {"email_backend": "brevo", "brevo_api_key": "k", "email_from": "a@b.example"}
    with pytest.raises(ValidationError, match="staging"):
        Settings(_env_file=None, environment="staging", **common, **brevo)
    assert Settings(_env_file=None, **common).environment == "production"
