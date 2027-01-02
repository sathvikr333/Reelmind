"""Deploying safely: migrations that survive a rollback, the release check,
and which backups are kept."""

import re
from pathlib import Path

import pytest
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text

from scripts import check_release, migrate, retention, store_backup

NEW, OLD = "bbbbbbb" + "0" * 33, "aaaaaaa" + "0" * 33


# ---------- migrate ----------


@pytest.fixture
def empty_db(engine):
    """A database of our own: these tests change its version."""
    name = f"{engine.url.database}_migrate"
    assert re.fullmatch(r"reelmind_test[a-z0-9_]*_migrate", name)
    admin = create_engine(engine.url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        conn.execute(text(f'CREATE DATABASE "{name}"'))
    own = create_engine(engine.url.set(database=name))
    yield own
    own.dispose()
    with admin.connect() as conn:
        conn.execute(text(f'DROP DATABASE "{name}" WITH (FORCE)'))
    admin.dispose()


def url(engine) -> str:
    return engine.url.render_as_string(hide_password=False)


def version(engine) -> str:
    with engine.connect() as conn:
        return conn.scalar(text("SELECT version_num FROM alembic_version"))


def test_migrating_twice_then_rolling_back_the_code(empty_db):
    head = ScriptDirectory.from_config(migrate.alembic_config()).get_current_head()
    assert migrate.migrate(url(empty_db)) == "head"
    assert version(empty_db) == head
    assert migrate.migrate(url(empty_db)) == "head"  # nothing to do
    # What older code sees after a rollback: a version it doesn't know.
    with empty_db.begin() as conn:
        conn.execute(text("UPDATE alembic_version SET version_num = 'f00000000000'"))
    assert migrate.migrate(url(empty_db)) == "newer"
    assert version(empty_db) == "f00000000000"


# ---------- which backups to keep ----------


def name(stamp, ending=".dump.gpg") -> str:
    return f"reelmind-remote-neondb-{stamp}-030000{ending}"


def test_two_weeks_of_days_and_six_months_are_kept():
    days = [name(f"2026{m:02}{d:02}") for m in range(1, 13) for d in range(1, 29)]
    kept = set(days) - set(retention.to_delete(days))
    december = {name(f"202612{d:02}") for d in range(15, 29)}
    months = {name(f"2026{m:02}28") for m in range(7, 13)}
    assert kept == december | months


def test_few_backups_and_unknown_files_are_never_deleted():
    names = [name("20200101"), "notes.txt", "reelmind-old.dump", name("20200102", ".dump.partial")]
    assert retention.to_delete(names) == []
    assert retention.to_delete([]) == []


class Bucket:
    def __init__(self, names, size=None):
        self.objects, self.size = {store_backup.PREFIX + n: 1 for n in names}, size

    def upload_file(self, path, bucket, key):
        self.objects[key] = Path(path).stat().st_size

    def head_object(self, Bucket, Key):  # noqa: N803 (boto3's names)
        return {"ContentLength": self.size if self.size is not None else self.objects[Key]}

    def get_paginator(self, _):
        return self

    def paginate(self, Bucket, Prefix):  # noqa: N803
        return [{"Contents": [{"Key": k} for k in self.objects]}, {}]

    def delete_object(self, Bucket, Key):  # noqa: N803
        del self.objects[Key]


def encrypted(tmp_path, stamp="20261228"):
    path = tmp_path / name(stamp)
    path.write_bytes(b"\x8c\x0d\x04 encrypted")
    return path


def test_storing_deletes_old_ones_but_only_after_a_good_upload(tmp_path):
    old = [name(f"202612{d:02}") for d in range(1, 21)]
    broken = Bucket(old, size=3)
    with pytest.raises(SystemExit, match="different size"):
        store_backup.store(encrypted(tmp_path), broken, "b")
    assert len(broken.objects) == 21
    good = Bucket(old)
    assert len(store_backup.store(encrypted(tmp_path), good, "b")) == 7
    assert store_backup.PREFIX + name("20261228") in good.objects and len(good.objects) == 14


def test_an_unencrypted_backup_is_refused(tmp_path):
    plain = tmp_path / name("20261228")  # even with the right name
    plain.write_bytes(b"PGDMP plain")
    wrong_name = tmp_path / name("20261228", ".dump")
    wrong_name.write_bytes(b"\x8c...")
    for path in (plain, wrong_name):
        bucket = Bucket([])
        with pytest.raises(SystemExit, match="Refusing"):
            store_backup.store(path, bucket, "b")
        assert bucket.objects == {}


# ---------- the release check ----------


class World:
    """Our API, website and Render, as check_release.fetch sees them."""

    def __init__(self, live=NEW, broken=()):
        self.live, self.broken, self.rolled_back_to = live, set(broken), None
        self.asked_for, self.deploys = None, [("new", "live", NEW), ("bad", "build_failed", "c" * 40)]
        self.deploys.append(("old", "deactivated", OLD))

    def fetch(self, address, *, method="GET", token=None, body=None):
        path = address.split("//", 1)[1].split("/", 1)[1]
        if address.startswith(check_release.RENDER):
            assert token == "key"
            if method == "POST" and path.endswith("/deploys"):
                self.asked_for = body["commitId"]
                return 201, {}
            if method == "POST":
                self.rolled_back_to, self.live = body["deployId"], OLD
                return 201, {}
            return 200, [{"deploy": {"id": i, "status": s, "commit": {"id": c}}} for i, s, c in self.deploys]
        if self.live in self.broken and path not in ("ping", ""):
            return 500, None
        return 200, {
            "ping": {"status": "ok", "commit": self.live[:7]},
            "api/ping": {"status": "ok"},
            "health": {"database": "connected"},
            "genres": ["Drama"],
            "": '<div id="root"></div>',
        }.get(path, {"items": [], "total": 0})


@pytest.fixture
def check(monkeypatch):
    def run(world, *extra):
        monkeypatch.setattr(check_release, "fetch", world.fetch)
        monkeypatch.setattr(check_release.time, "sleep", lambda _: None)
        monkeypatch.setattr(check_release, "DEPLOY_WAIT", 0)
        monkeypatch.setattr(check_release.wait_for, "__defaults__", (0, 0, None))
        monkeypatch.setattr("sys.argv", ["x", "--api", "https://api.example", "--commit", NEW, *extra])
        return check_release.main()

    monkeypatch.setenv("RENDER_API_KEY", "key")
    monkeypatch.setenv("RENDER_SERVICE_ID", "srv")
    return run


def test_a_good_release_is_left_alone(check):
    world = World()
    assert check(world, "--site", "https://site.example", "--rollback") == 0
    assert world.rolled_back_to is None


def test_a_broken_release_goes_back_to_the_last_one_that_worked(check, capsys):
    world = World(broken=[NEW])
    assert check(world, "--rollback") == 1  # still red: somebody has to look
    assert world.rolled_back_to == "old"
    assert "the earlier version works" in capsys.readouterr().out


def test_no_rollback_when_not_asked_or_not_possible(check, monkeypatch, capsys):
    world = World(broken=[NEW])
    assert check(world) == 1 and world.rolled_back_to is None
    monkeypatch.delenv("RENDER_API_KEY")
    # Green: a red check would keep Render from deploying at all.
    assert check(world, "--rollback") == 0 and world.rolled_back_to is None
    assert "Not checked" in capsys.readouterr().out


def test_a_deploy_render_does_not_start_is_asked_for_once(check, monkeypatch):
    monkeypatch.setattr(check_release, "ASK_AFTER", 0)
    monkeypatch.setattr(check_release.Render, "_newer", lambda *_: False)
    world = World(live=OLD)
    world.deploys = [("old", "live", OLD)]
    check(world, "--rollback")
    assert world.asked_for == NEW


def test_a_release_replaced_by_a_newer_one_is_not_a_failure(check):
    world = World(live="d" * 40)
    world.deploys = [("newer", "live", "d" * 40), ("old", "deactivated", OLD)]
    assert check(world, "--rollback") == 0 and world.rolled_back_to is None


def test_a_release_that_never_starts_is_reported_not_rolled_back(check, capsys):
    world = World(live=OLD)
    assert check(world, "--rollback") == 1 and world.rolled_back_to is None
    assert "never went live" in capsys.readouterr().out


def test_a_push_that_did_not_change_the_backend_needs_no_new_version(check, monkeypatch, capsys):
    monkeypatch.setattr(check_release, "same_backend", lambda one, other: True)
    assert check(World(live=OLD), "--rollback") == 0
    assert "The release works" in capsys.readouterr().out


def test_comparing_the_backend_of_two_commits():
    assert check_release.same_backend("HEAD", "HEAD")
    assert not check_release.same_backend("0" * 7, "HEAD")  # unknown: keep waiting
