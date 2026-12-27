"""Email verification and password reset links."""

import re
from datetime import timedelta

import pytest
from sqlalchemy import select

from app import mailer, ratelimit, sessions
from app.config import settings
from app.models import EmailToken, User
from tests.helpers_tdd import PASSWORD, auth, cheap_hashing, make_user  # noqa: F401

NEW = "a brand new password"


@pytest.fixture
def outbox(monkeypatch):
    sent = []
    monkeypatch.setattr(settings, "email_backend", "log")
    monkeypatch.setattr(settings, "public_url", "https://reelmind.example/")
    monkeypatch.setattr(mailer, "send", lambda to, subject, body: sent.append((to, subject, body)))
    return sent


@pytest.fixture
def alice(db):
    return make_user(db, "alice", password=PASSWORD)


def token_from(message) -> str:
    return re.search(r"#token=([\w-]+)", message[2]).group(1)


def ask_reset(client, email="alice@example.com"):
    return client.post("/auth/password-reset/request", json={"email": email})


def confirm(client, token, password=NEW):
    return client.post("/auth/password-reset/confirm", json={"token": token, "new_password": password})


def verify(client, token):
    return client.post("/auth/email/verify", json={"token": token})


def ask_verify(client, user):
    return client.post("/auth/email/verify-request", headers=auth(user))


def log_in(client, password):
    return client.post("/auth/login", json={"email": "alice@example.com", "password": password})


def test_email_off_means_503_for_both_requests(client, db, alice, monkeypatch):
    monkeypatch.setattr(settings, "email_backend", "off")
    for response in (ask_reset(client), ask_reset(client, "nobody@example.com"), ask_verify(client, alice)):
        assert (response.status_code, response.json()["code"]) == (503, "email_off")
    assert client.get("/features").json()["email"] is False
    assert db.scalar(select(EmailToken)) is None


def test_unknown_email_gets_the_same_answer_and_no_mail(client, db, alice, outbox):
    known, unknown = ask_reset(client), ask_reset(client, "nobody@example.com")
    assert (known.status_code, known.json()) == (unknown.status_code, unknown.json()) == (202, {"status": "ok"})
    assert [m[0] for m in outbox] == ["alice@example.com"]


@pytest.fixture
def no_wait(monkeypatch):
    """Switch off the five minutes between two reset links."""
    monkeypatch.setattr("app.routers.account.RESET_AGAIN_AFTER", timedelta(0))


def test_a_stranger_cannot_cancel_a_reset_link_by_asking_again(client, db, alice, outbox):
    ask_reset(client)
    again = ask_reset(client)
    assert (again.status_code, again.json()) == (202, {"status": "ok"})  # doesn't say so
    assert len(outbox) == 1
    # Five minutes later a new one may be asked for.
    db.scalar(select(EmailToken)).expires_at -= timedelta(minutes=5, seconds=1)
    db.commit()
    ask_reset(client)
    assert len(outbox) == 2
    assert confirm(client, token_from(outbox[1])).status_code == 204


def test_the_first_reset_link_works_after_someone_asks_again(client, db, alice, outbox):
    ask_reset(client)
    ask_reset(client)
    assert confirm(client, token_from(outbox[0])).status_code == 204


def test_too_many_mails_stay_silent(client, db, alice, outbox, no_wait):
    answers = [ask_reset(client) for _ in range(7)]
    assert {(a.status_code, a.text) for a in answers} == {(202, '{"status":"ok"}')}
    assert len(outbox) == 5


def test_reset_requests_are_limited_per_ip_for_any_address(client, db, outbox):
    codes = [ask_reset(client, f"n{i}@example.com").status_code for i in range(11)]
    assert codes == [202] * 10 + [429]


def test_the_daily_allowance_for_all_mail(client, db, alice, outbox, monkeypatch):
    monkeypatch.setattr("app.routers.account.VERIFY_TOTAL", ratelimit.Limit("email:verify", 1, 86400))
    monkeypatch.setattr("app.routers.account.RESET_TOTAL", ratelimit.Limit("email:reset", 1, 86400))
    assert ask_verify(client, alice).status_code == 202
    assert ask_verify(client, alice).status_code == 429
    # Verification mails have their own pot: resetting a password still works.
    assert ask_reset(client).status_code == 202
    assert ask_reset(client).status_code == 202  # over the limit, but it doesn't say so
    assert len(outbox) == 2


def test_the_token_only_travels_after_the_hash(client, db, alice, outbox):
    ask_reset(client)
    ask_verify(client, alice)
    pages = []
    for message in outbox:
        url = re.search(r"https://\S+", message[2]).group(0)
        before, fragment = url.split("#")
        assert "?" not in before and fragment.startswith("token=")
        assert fragment.removeprefix("token=") not in before
        pages.append(before)
    assert pages == ["https://reelmind.example/reset-password", "https://reelmind.example/verify-email"]
    stored = db.scalars(select(EmailToken.token_hash)).all()
    assert not {token_from(m) for m in outbox} & set(stored)


def test_reset_changes_the_password_once_and_ends_sessions(client, db, alice, outbox):
    before = log_in(client, PASSWORD)
    old_headers = {"Authorization": f"Bearer {before.json()['access_token']}"}
    old_cookie = before.cookies["rm_refresh"]
    client.cookies.clear()
    ask_reset(client)
    token = token_from(outbox[0])
    assert confirm(client, token).status_code == 204
    assert client.get("/users/me", headers=old_headers).status_code == 401
    assert client.post("/auth/refresh", headers={"Cookie": f"rm_refresh={old_cookie}"}).status_code == 401
    assert log_in(client, PASSWORD).status_code == 401
    assert log_in(client, NEW).status_code == 200
    again = confirm(client, token, "yet another password")
    assert (again.status_code, again.json()["code"]) == (400, "bad_link")
    db.expire_all()
    assert db.get(User, alice.id).email_verified_at is not None


def test_an_expired_link_does_nothing(client, db, alice, outbox):
    ask_reset(client)
    db.scalar(select(EmailToken)).expires_at = sessions.now() - timedelta(seconds=1)
    db.commit()
    assert confirm(client, token_from(outbox[0])).status_code == 400
    assert log_in(client, PASSWORD).status_code == 200


@pytest.mark.parametrize(("purpose", "lasts"), [("reset", timedelta(minutes=30)), ("verify", timedelta(hours=24))])
def test_link_lifetimes(client, db, alice, outbox, purpose, lasts):
    ask_reset(client) if purpose == "reset" else ask_verify(client, alice)
    expires = db.scalar(select(EmailToken.expires_at))
    assert lasts - timedelta(minutes=1) < expires - sessions.now() <= lasts


def test_purposes_cannot_be_swapped(client, db, alice, outbox):
    ask_reset(client)
    ask_verify(client, alice)
    reset, verification = (token_from(m) for m in outbox)
    assert verify(client, reset).status_code == 400
    assert confirm(client, verification).status_code == 400
    assert confirm(client, reset).status_code == 204  # the failed tries did not use them up
    assert verify(client, verification).status_code == 204


@pytest.mark.parametrize("purpose", ["reset", "verify"])
def test_a_new_link_kills_the_old_one(client, db, alice, outbox, no_wait, purpose):
    for _ in range(2):
        ask_reset(client) if purpose == "reset" else ask_verify(client, alice)
    old, new = (token_from(m) for m in outbox)
    use = confirm if purpose == "reset" else verify
    assert use(client, old).status_code == 400
    assert use(client, new).status_code == 204


def test_verification_is_single_use_and_then_not_resent(client, db, alice, outbox):
    ask_verify(client, alice)
    token = token_from(outbox[0])
    assert verify(client, token).status_code == 204
    assert verify(client, token).status_code == 400
    assert client.get("/users/me", headers=auth(alice)).json()["email_verified"] is True
    assert ask_verify(client, alice).json() == {"status": "already_verified"}
    assert len(outbox) == 1


def test_changing_the_password_kills_a_pending_reset_link(client, db, alice, outbox):
    ask_reset(client)
    body = {"current_password": PASSWORD, "new_password": NEW}
    assert client.post("/auth/password", json=body, headers=auth(alice)).status_code == 200
    assert confirm(client, token_from(outbox[0]), "yet another password").status_code == 400


def test_guessing_links_is_limited(client, db):
    codes = [verify(client, "x" * 40).status_code for _ in range(31)]
    assert codes == [400] * 30 + [429]
