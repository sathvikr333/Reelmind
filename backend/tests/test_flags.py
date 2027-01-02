"""Feature flags: switched off means off on the server, not only hidden."""

import pytest

from app import flags
from app.models import FeatureFlag
from scripts.flags import change, show
from tests.test_auth import register


@pytest.fixture(autouse=True)
def fresh():
    flags.reset()
    yield
    flags.reset()


def switch(db, *args, **kwargs):
    change(db, *args, **kwargs)
    flags.reset()


def test_everything_is_on_until_somebody_changes_it(client):
    answer = client.get("/features").json()
    assert answer["groups"] and answer["reviews"] and answer["sign_up"]


def test_a_feature_that_is_off_refuses_direct_calls(client, db):
    token = register(client).json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    assert client.get("/groups", headers=headers).status_code == 200
    switch(db, "groups", False)
    refused = client.get("/groups", headers=headers)
    assert refused.status_code == 503 and refused.json()["code"] == "feature_off"
    assert client.post("/groups", headers=headers, json={"name": "Night owls"}).status_code == 503
    assert client.get("/features").json()["groups"] is False
    switch(db, "groups", True)
    assert client.get("/groups", headers=headers).status_code == 200


def test_no_new_accounts_while_sign_up_is_off(client, db):
    switch(db, "sign_up", False)
    assert register(client).status_code == 503


def test_some_people_first(db):
    class Person:
        def __init__(self, id):
            self.id = id

    db.add(FeatureFlag(name="groups", enabled=True, percent=30, user_ids=[7]))
    db.commit()
    assert not flags.is_on(db, "groups")  # a guest
    assert flags.is_on(db, "groups", Person(7))
    chosen = {n for n in range(1000, 3000) if flags.is_on(db, "groups", Person(n))}
    assert 500 < len(chosen) < 700
    switch(db, "groups", True, 60)  # more people: nobody loses it again
    assert all(flags.is_on(db, "groups", Person(n)) for n in chosen)


def test_the_table_is_read_every_30_seconds_and_a_failure_changes_nothing(db, monkeypatch):
    now = [0.0]
    monkeypatch.setattr(flags, "clock", lambda: now[0])
    assert flags.is_on(db, "reviews")
    change(db, "reviews", False)
    assert flags.is_on(db, "reviews")  # not read again yet
    now[0] = 31
    assert not flags.is_on(db, "reviews")

    class Broken:
        def scalars(self, _):
            raise RuntimeError

        def rollback(self):
            pass

    now[0] = 62
    assert not flags.is_on(Broken(), "reviews")


def test_the_script(client, db):
    register(client)
    change(db, "uploads", True, 0, ("ALICE",))
    assert any("0% of members and 1 chosen" in line for line in show(db))
    with pytest.raises(SystemExit):
        change(db, "uploads", True, 0, ("nobody",))
    with pytest.raises(KeyError):
        flags.require("grups")
