"""Two-factor sign-in: enrolment, the second step, and ways to get around it."""

import base64
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pyotp
import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from cryptography.fernet import Fernet
from sqlalchemy import func, inspect, select

from app import security, two_factor
from app.config import Settings, settings
from app.database import Base
from app.models import RecoveryCode, RefreshToken, TwoFactor, User
from tests import test_concurrency
from tests.helpers_tdd import PASSWORD, auth, cheap_hashing, make_user  # noqa: F401
from tests.test_concurrency import together

KEY, OTHER_KEY = Fernet.generate_key().decode(), Fernet.generate_key().decode()
real, real_engine, setup = test_concurrency.real, test_concurrency.real_engine, test_concurrency.setup
NOW = 1_800_000_015.0  # the middle of a half minute


@pytest.fixture(autouse=True)
def keyed(monkeypatch):
    monkeypatch.setattr(settings, "two_factor_key", KEY)


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    now = [NOW]
    monkeypatch.setattr(two_factor, "time", SimpleNamespace(time=lambda: now[0]))
    return now


def code(secret, steps=0, at=NOW):
    return pyotp.TOTP(secret).generate_otp(int(at // 30) + steps)


def wrong(secret):
    valid = {code(secret, s) for s in (-1, 0, 1)}
    return next(c for c in ("000000", "111111", "222222", "333333") if c not in valid)


def set_up(client, user):
    response = client.post("/me/two-factor/setup", json={"password": PASSWORD}, headers=auth(user))
    assert response.status_code == 200, response.text
    return response.json()["secret"]


def enrol(client, db, name="alice"):
    """A user with 2FA on. The enrolment used the previous half minute, so the
    current one is still free for signing in."""
    user = make_user(db, name, password=PASSWORD)
    secret = set_up(client, user)
    response = client.post("/me/two-factor/enable", json={"code": code(secret, -1)}, headers=auth(user))
    assert response.status_code == 200, response.text
    client.cookies.clear()
    db.refresh(user)
    return user, secret, response.json()["recovery_codes"]


def login(client, name="alice", password=PASSWORD):
    return client.post("/auth/login", json={"email": f"{name}@example.com", "password": password})


def ticket(client, name="alice"):
    response = login(client, name)
    assert response.status_code == 200, response.text
    return response.json()["ticket"]


def second(client, the_ticket, the_code, **headers):
    return client.post("/auth/login/two-factor", json={"ticket": the_ticket, "code": the_code}, headers=headers)


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def sessions_of(db, user):
    live = select(RefreshToken).where(RefreshToken.user_id == user.id, RefreshToken.revoked_at.is_(None))
    return db.scalars(live).all()


# ---------- the algorithm ----------


@pytest.mark.parametrize(
    ("at", "expected"),
    [
        (59, "287082"),
        (1111111109, "081804"),
        (1111111111, "050471"),
        (1234567890, "005924"),
        (2000000000, "279037"),
        (20000000000, "353130"),
    ],
)
def test_rfc_6238_vectors(at, expected):
    secret = base64.b32encode(b"12345678901234567890").decode()
    assert two_factor.match_step(secret, expected, at) == at // 30


def test_one_step_of_clock_drift_and_no_more():
    secret = two_factor.new_secret()
    step = int(NOW // 30)
    for offset in (-1, 0, 1):
        assert two_factor.match_step(secret, code(secret, offset), NOW) == step + offset
    for offset in (-2, 2):
        assert two_factor.match_step(secret, code(secret, offset), NOW) is None
    assert two_factor.match_step(secret, "١٢٣٤٥٦", NOW) is None


# ---------- enrolment ----------


def test_setup_then_enable(client, db):
    user = make_user(db, "alice", password=PASSWORD)
    assert client.get("/me/two-factor", headers=auth(user)).json() == {
        "available": True,
        "enabled": False,
        "recovery_codes_left": 0,
    }
    response = client.post("/me/two-factor/setup", json={"password": PASSWORD}, headers=auth(user))
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    body = response.json()
    uri = urlsplit(body["otpauth_uri"])
    assert (uri.scheme, uri.netloc) == ("otpauth", "totp")
    assert parse_qs(uri.query) == {"secret": [body["secret"]], "issuer": ["ReelMind"]}
    assert body["qr_svg"].startswith("data:image/svg+xml")

    enabled = client.post("/me/two-factor/enable", json={"code": code(body["secret"])}, headers=auth(user))
    assert enabled.status_code == 200 and enabled.headers["cache-control"] == "no-store"
    codes = enabled.json()["recovery_codes"]
    assert len(set(codes)) == 10 and all(len(two_factor.clean(c)) == 16 for c in codes)
    stored = set(db.scalars(select(RecoveryCode.code_hash)))
    assert stored == {security.hash_token(two_factor.clean(c)) for c in codes}
    state = client.get("/me/two-factor", headers=bearer(enabled.json()["access_token"])).json()
    assert state == {"available": True, "enabled": True, "recovery_codes_left": 10}


def test_the_secret_is_encrypted_and_useless_on_another_account(client, db):
    user, secret, _ = enrol(client, db)
    stored = db.get(TwoFactor, user.id).secret_encrypted
    assert secret not in stored
    assert two_factor.decrypt_secret(user.id, stored) == secret

    other, _, _ = enrol(client, db, "mallory")
    db.get(TwoFactor, other.id).secret_encrypted = stored
    db.commit()
    response = second(client, ticket(client, "mallory"), code(secret))
    assert response.status_code == 503 and response.json()["code"] == "two_factor_unavailable"


def test_enabling_ends_the_other_sessions_and_keeps_this_one(client, db):
    user = make_user(db, "alice", password=PASSWORD)
    elsewhere = login(client)
    old_cookie, old_token = elsewhere.cookies["rm_refresh"], elsewhere.json()["access_token"]
    client.cookies.clear()
    secret = set_up(client, user)
    response = client.post("/me/two-factor/enable", json={"code": code(secret)}, headers=auth(user))
    new_cookie, new_token = response.cookies["rm_refresh"], response.json()["access_token"]

    assert len(sessions_of(db, user)) == 1
    assert client.get("/users/me", headers=bearer(old_token)).status_code == 401
    assert client.get("/users/me", headers=bearer(new_token)).status_code == 200
    client.cookies.clear()
    assert client.post("/auth/refresh", headers={"Cookie": f"rm_refresh={old_cookie}"}).status_code == 401
    client.cookies.clear()
    assert client.post("/auth/refresh", headers={"Cookie": f"rm_refresh={new_cookie}"}).status_code == 200


def test_setup_and_enable_mistakes(client, db):
    user = make_user(db, "alice", password=PASSWORD)
    refused = client.post("/me/two-factor/setup", json={"password": "wrong"}, headers=auth(user))
    assert (refused.status_code, refused.json()["code"]) == (403, "wrong_password")
    early = client.post("/me/two-factor/enable", json={"code": "123456"}, headers=auth(user))
    assert (early.status_code, early.json()["code"]) == (409, "two_factor_not_set_up")

    first = set_up(client, user)
    latest = set_up(client, user)  # replaces the unfinished one
    assert first != latest
    bad = client.post("/me/two-factor/enable", json={"code": wrong(latest)}, headers=auth(user))
    assert (bad.status_code, bad.json()["code"]) == (403, "wrong_code")
    assert client.post("/me/two-factor/enable", json={"code": code(latest)}, headers=auth(user)).status_code == 200
    db.refresh(user)
    for url, body in (("setup", {"password": PASSWORD}), ("enable", {"code": code(latest, 1)})):
        again = client.post(f"/me/two-factor/{url}", json=body, headers=auth(user))
        assert (again.status_code, again.json()["code"]) == (409, "two_factor_enabled")


def test_an_unfinished_setup_changes_nothing_about_signing_in(client, db):
    set_up(client, make_user(db, "alice", password=PASSWORD))
    body = login(client).json()
    assert set(body) == {"access_token", "token_type", "expires_in", "user"}


@pytest.mark.parametrize("url", ["", "/setup", "/enable", "/disable", "/recovery-codes"])
def test_guests_are_refused(client, url):
    assert client.request("POST" if url else "GET", f"/me/two-factor{url}", json={}).status_code == 401


# ---------- signing in ----------


def test_the_password_alone_gives_no_session(client, db):
    user, secret, _ = enrol(client, db)
    before = len(sessions_of(db, user))
    response = login(client)
    body = response.json()
    assert set(body) == {"two_factor_required", "ticket"} and body["two_factor_required"] is True
    assert "set-cookie" not in response.headers and response.headers["cache-control"] == "no-store"
    assert len(sessions_of(db, user)) == before

    done = second(client, body["ticket"], f" {code(secret)[:3]} {code(secret)[3:]} ")
    assert done.status_code == 200 and set(done.json()) == {"access_token", "token_type", "expires_in", "user"}
    cookie = done.headers["set-cookie"].lower()
    assert "rm_refresh=" in cookie and "httponly" in cookie and "path=/auth" in cookie
    assert done.headers["cache-control"] == "no-store"
    assert len(sessions_of(db, user)) == before + 1


def test_a_wrong_password_looks_the_same_as_without_2fa(client, db):
    enrol(client, db)
    response = login(client, password="wrong")
    assert response.status_code == 401 and "ticket" not in response.text


def test_a_code_works_once_and_older_ones_not_at_all(client, db):
    _, secret, _ = enrol(client, db)
    assert second(client, ticket(client), code(secret)).status_code == 200
    for stale in (code(secret), code(secret, -1)):
        replay = second(client, ticket(client), stale)
        assert (replay.status_code, replay.json()["code"]) == (401, "wrong_code")
    assert second(client, ticket(client), code(secret, 1)).status_code == 200


@pytest.mark.parametrize("style", [str, str.lower, lambda c: c.replace("-", ""), lambda c: c.replace("-", " ")])
def test_a_recovery_code_works_once_however_it_is_typed(client, db, style):
    user, _, codes = enrol(client, db)
    assert second(client, ticket(client), style(codes[0])).status_code == 200
    assert second(client, ticket(client), codes[0]).status_code == 401
    assert two_factor.recovery_codes_left(db, user.id) == 9


def test_odd_input_is_just_a_wrong_code(client, db):
    enrol(client, db)
    for odd in ("", "abc", "١٢٣٤٥٦", "é" * 16):
        assert second(client, ticket(client), odd).json()["code"] == "wrong_code"
    assert second(client, ticket(client), "1" * 65).status_code == 422


def test_tickets_and_access_tokens_are_not_interchangeable(client, db):
    user, secret, _ = enrol(client, db)
    the_ticket = ticket(client)
    assert client.get("/users/me", headers=bearer(the_ticket)).status_code == 401
    assert security.decode_access_token(the_ticket) is None
    access = security.create_access_token(user.id, user.token_version)
    for fake in (access, "garbage", the_ticket[:-2]):
        response = second(client, fake, code(secret))
        assert (response.status_code, response.json()["code"]) == (401, "sign_in_again")


def test_an_expired_ticket(client, db, monkeypatch):
    _, secret, _ = enrol(client, db)
    monkeypatch.setattr(security, "TICKET_MINUTES", -1)
    assert second(client, ticket(client), code(secret)).json()["code"] == "sign_in_again"


def test_a_ticket_dies_with_the_password(client, db):
    user, secret, _ = enrol(client, db)
    the_ticket = ticket(client)
    changed = client.post(
        "/auth/password",
        json={"current_password": PASSWORD, "new_password": "a brand new passphrase"},
        headers=auth(user),
    )
    assert changed.status_code == 200
    assert second(client, the_ticket, code(secret)).json()["code"] == "sign_in_again"
    assert two_factor.is_enabled(db, user.id)


def test_a_password_reset_leaves_2fa_on(client, db):
    from app.models import EmailToken
    from app.sessions import now

    user, _, _ = enrol(client, db)
    raw, hashed = security.new_token()
    db.add(EmailToken(token_hash=hashed, user_id=user.id, purpose="reset", expires_at=now().replace(year=2090)))
    db.commit()
    new = "a brand new passphrase"
    assert client.post("/auth/password-reset/confirm", json={"token": raw, "new_password": new}).status_code == 204
    assert login(client, password=new).json()["two_factor_required"] is True


# ---------- limits ----------


def test_guessing_is_limited_per_address_and_per_account(client, db, monkeypatch):
    monkeypatch.setattr(settings, "proxy_secret", "p" * 40)

    def from_ip(n):
        return {"x-reelmind-proxy": "p" * 40, "x-reelmind-client-ip": f"203.0.113.{n}"}

    _, secret, codes = enrol(client, db)
    the_ticket = ticket(client)
    answers = [second(client, the_ticket, wrong(secret), **from_ip(1)) for _ in range(12)]
    assert [a.status_code for a in answers] == [401] * 5 + [429] * 7
    assert int(answers[-1].headers["retry-after"]) > 0
    # The blocked address didn't use up the account's attempts: five remain.
    assert second(client, the_ticket, code(secret), **from_ip(1)).status_code == 429
    answers = [second(client, the_ticket, wrong(secret), **from_ip(2)) for _ in range(5)]
    assert [a.status_code for a in answers] == [401] * 5
    # Ten for the account: even the right code waits, from anywhere...
    assert second(client, the_ticket, code(secret), **from_ip(3)).status_code == 429
    # ...but the owner isn't locked out: a recovery code can't be guessed.
    assert second(client, the_ticket, codes[0], **from_ip(3)).status_code == 200


@pytest.fixture
def sent(monkeypatch):
    mails = []
    monkeypatch.setattr("app.mailer.enabled", lambda: True)
    monkeypatch.setattr("app.mailer.send", lambda *mail: mails.append(mail))
    return mails


def test_guessing_for_days_is_limited_and_the_owner_hears_of_it(client, db, sent, monkeypatch):
    monkeypatch.setattr(two_factor, "CODE_DAY", two_factor.ratelimit.Limit("two_factor:day", 6, 86400))
    monkeypatch.setattr(two_factor, "CODE_USER_IP", two_factor.ratelimit.Limit("two_factor:user_ip", 100, 900))
    user, secret, codes = enrol(client, db)
    user.email_verified_at = func.now()
    db.commit()
    the_ticket = ticket(client)
    guess = lambda code: second(client, the_ticket, code).status_code  # noqa: E731
    assert [guess(wrong(secret)) for _ in range(5)] == [401] * 5
    assert [guess("ABCD-EFGH-ABCD-EFGH") for _ in range(3)] == [401] * 3  # don't count, so no more emails
    assert [guess(wrong(secret)) for _ in range(3)] == [401, 429, 429]
    assert [(to, subject) for to, subject, _ in sent] == [(user.email, "Someone may know your password")]  # once
    assert second(client, the_ticket, codes[0]).status_code == 200


def test_the_password_alone_cannot_use_up_the_owners_sign_ins(client, db, monkeypatch):
    monkeypatch.setattr("app.routers.auth.SIGN_INS", two_factor.ratelimit.Limit("login_ok:user", 2, 900))
    _, _, codes = enrol(client, db)
    for _ in range(4):
        the_ticket = ticket(client)
    assert [second(client, the_ticket, c).status_code for c in codes[:3]] == [200, 200, 429]


def test_the_owner_is_told_about_changes_at_a_proven_address(client, db, sent):
    user, _, codes = enrol(client, db)
    assert sent == []  # the address isn't proven
    user.email_verified_at = func.now()
    db.commit()
    body = {"password": PASSWORD, "code": codes[0]}
    assert client.post("/me/two-factor/disable", json=body, headers=auth(user)).status_code == 204
    [(to, _, text)] = sent
    assert to == user.email and "switched off" in text


def test_one_address_is_limited_over_all_accounts(client, db, monkeypatch):
    monkeypatch.setattr(two_factor, "CODE_IP", two_factor.ratelimit.Limit("two_factor:ip", 3, 900))
    _, secret, _ = enrol(client, db)
    _, other, _ = enrol(client, db, "bob")
    first, second_ticket = ticket(client), ticket(client, "bob")
    for _ in range(3):
        assert second(client, first, wrong(secret)).status_code == 401
    assert second(client, second_ticket, code(other)).status_code == 429


def test_successful_sign_ins_do_not_count(client, db):
    _, _, codes = enrol(client, db)
    for recovery in codes:
        assert second(client, ticket(client), recovery).status_code == 200


def test_password_limits_still_apply_with_2fa(client, db):
    enrol(client, db)
    for _ in range(10):
        assert login(client, password="wrong").status_code == 401
    assert login(client).status_code == 429


def test_guessing_the_code_when_managing_2fa_is_limited(client, db):
    user, secret, _ = enrol(client, db)
    body = {"password": PASSWORD, "code": wrong(secret)}
    answers = [client.post("/me/two-factor/disable", json=body, headers=auth(user)) for _ in range(11)]
    assert [a.status_code for a in answers] == [403] * 10 + [429]


# ---------- turning it off, new codes ----------


def test_disable_needs_password_and_code(client, db):
    user, secret, _ = enrol(client, db)

    def disable(password, the_code):
        body = {"password": password, "code": the_code}
        return client.post("/me/two-factor/disable", json=body, headers=auth(user))

    assert disable("wrong", code(secret)).json()["code"] == "wrong_password"
    assert disable(PASSWORD, wrong(secret)).json()["code"] == "wrong_code"
    assert disable(PASSWORD, code(secret)).status_code == 204
    assert db.scalars(select(TwoFactor)).all() == [] and db.scalars(select(RecoveryCode)).all() == []
    assert "access_token" in login(client).json()
    assert disable(PASSWORD, code(secret, 1)).json()["code"] == "two_factor_not_enabled"


def test_new_recovery_codes_replace_the_old(client, db):
    user, secret, old = enrol(client, db)
    response = client.post(
        "/me/two-factor/recovery-codes", json={"password": PASSWORD, "code": code(secret)}, headers=auth(user)
    )
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    new = response.json()["recovery_codes"]
    assert len(new) == 10 and not set(new) & set(old)
    assert second(client, ticket(client), old[0]).status_code == 401
    assert second(client, ticket(client), new[0]).status_code == 200


def test_deleting_the_account_removes_everything(client, db):
    user, _, _ = enrol(client, db)
    response = client.post("/auth/delete-account", json={"password": PASSWORD}, headers=auth(user))
    assert response.status_code == 204
    assert db.scalars(select(User)).all() == []
    assert db.scalars(select(TwoFactor)).all() == [] and db.scalars(select(RecoveryCode)).all() == []


# ---------- the key ----------


def test_rotating_the_key(client, db, monkeypatch):
    user, secret, _ = enrol(client, db)
    monkeypatch.setattr(settings, "two_factor_key", f"{OTHER_KEY},{KEY}")
    assert second(client, ticket(client), code(secret)).status_code == 200
    # Using it moved it to the new key: the old one can now be retired.
    monkeypatch.setattr(settings, "two_factor_key", OTHER_KEY)
    assert second(client, ticket(client), code(secret, 1)).status_code == 200


@pytest.mark.parametrize("key", [None, OTHER_KEY])
def test_without_the_right_key_codes_fail_closed_and_recovery_works(client, db, monkeypatch, key):
    user, secret, codes = enrol(client, db)
    monkeypatch.setattr(settings, "two_factor_key", key)
    the_ticket = ticket(client)
    for _ in range(12):  # never counted as guesses
        refused = second(client, the_ticket, code(secret))
        assert (refused.status_code, refused.json()["code"]) == (503, "two_factor_unavailable")
    assert second(client, the_ticket, codes[0]).status_code == 200
    body = {"password": PASSWORD, "code": codes[1]}
    assert client.post("/me/two-factor/disable", json=body, headers=auth(user)).status_code == 204


def test_without_a_key_it_cannot_be_switched_on(client, db, monkeypatch):
    monkeypatch.setattr(settings, "two_factor_key", None)
    user = make_user(db, "alice", password=PASSWORD)
    assert client.get("/features").json()["two_factor"] is False
    assert client.get("/me/two-factor", headers=auth(user)).json()["available"] is False
    for url, body in (("setup", {"password": PASSWORD}), ("enable", {"code": "123456"})):
        response = client.post(f"/me/two-factor/{url}", json=body, headers=auth(user))
        assert response.json()["code"] == "two_factor_unavailable"
    monkeypatch.setattr(settings, "two_factor_key", KEY)
    assert client.get("/features").json()["two_factor"] is True


def test_the_key_is_checked_at_start_and_never_printed():
    def make(value):
        return Settings(
            _env_file=None, database_url="postgresql://u@localhost/x", jwt_secret="j" * 40, two_factor_key=value
        )

    assert make("").two_factor_key is None
    assert make(f" {KEY} , {OTHER_KEY} ").two_factor_key == f"{KEY},{OTHER_KEY}"
    with pytest.raises(ValueError, match="TWO_FACTOR_KEY") as error:
        make(f"{KEY},not-a-secret-key")
    assert "not-a-secret-key" not in str(error.value) and KEY not in str(error.value)


# ---------- the database ----------


def test_the_migration_goes_down_and_up_and_matches_the_models(engine):
    config = Config(str(Path(__file__).parent.parent / "alembic.ini"))
    mine = {"two_factor", "recovery_codes"}
    with engine.connect() as connection:
        transaction = connection.begin()
        config.attributes["connection"] = connection
        command.downgrade(config, "c4e2a7d91b60")
        assert not mine & set(inspect(connection).get_table_names())
        command.upgrade(config, "head")
        assert mine <= set(inspect(connection).get_table_names())
        context = MigrationContext.configure(
            connection, opts={"include_name": lambda name, kind, _: kind != "table" or name in mine}
        )
        ours = [
            d
            for d in compare_metadata(context, Base.metadata)
            if any(f"'{t}'" in repr(d) or f"{t}." in repr(d) for t in mine)
        ]
        assert ours == []
        transaction.rollback()


# ---------- at the same moment ----------


def real_enrolled(setup, name="alice"):
    user = make_user(setup, name, password=PASSWORD)
    secret, raw = two_factor.new_secret(), "ABCDEFGH234567AB"
    setup.add(
        TwoFactor(
            user_id=user.id, secret_encrypted=two_factor.encrypt_secret(user.id, secret), enabled_at=user.created_at
        )
    )
    setup.add(RecoveryCode(user_id=user.id, code_hash=security.hash_token(raw)))
    setup.commit()
    return user, secret, raw


@pytest.mark.parametrize("kind", ["totp", "recovery"])
def test_one_code_used_at_once_signs_in_once(real, setup, kind):
    for i in range(5):
        user, secret, raw = real_enrolled(setup, f"user{i}")
        the_code = code(secret) if kind == "totp" else raw
        the_ticket = security.create_two_factor_ticket(user.id, user.token_version)
        results = together(*[lambda c, t=the_ticket, x=the_code: second(c, t, x)] * 4)
        assert sorted(r.status_code for r in results) == [200, 401, 401, 401], [r.text for r in results]


def test_parallel_wrong_codes_cannot_exceed_the_limit(real, setup):
    user, secret, _ = real_enrolled(setup)
    the_ticket = security.create_two_factor_ticket(user.id, user.token_version)
    results = together(*[lambda c: second(c, the_ticket, wrong(secret))] * 20)
    codes = [r.status_code for r in results]
    assert codes.count(401) == 5 and codes.count(429) == 15, codes
