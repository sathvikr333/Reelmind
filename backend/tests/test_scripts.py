"""The maintenance scripts in backend/scripts/."""

import subprocess
import time
from contextlib import nullcontext
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.config import settings
from app.models import Genre, Movie, MovieGenre
from scripts import _pgtools, _target, backup_db, repair_genres, restore_db, seed_tmdb
from tests.conftest import FakeTMDB
from tests.test_movies import add_movie

SECRET = "s3cr3t-P@ss"
REMOTE = "postgresql://owner:s3cr3t-P%40ss@ep-abc.example.com:5432/neondb?sslmode=require"
LOCAL = "postgresql+psycopg://postgres:s3cr3t-P%40ss@localhost:5432/reelmind"
DRAMA = {"id": 18, "name": "Drama"}


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    """Settings in the developer's shell must not change these results."""
    for name in (_target.REMOTE_ENV, "PGHOST", "PGHOSTADDR", "PGSERVICE", "PG_BIN"):
        monkeypatch.delenv(name, raising=False)


def no_input(prompt):
    raise AssertionError("should not have asked for confirmation")


# --- which database ---------------------------------------------------------


@pytest.mark.parametrize("host", ["localhost", "127.0.0.1", "[::1]", "LOCALHOST"])
def test_local_hosts(host):
    assert _target.parse_target(f"postgresql://u:p@{host}:5432/reelmind").is_local


@pytest.mark.parametrize(
    "url",
    [
        REMOTE,
        "postgresql://u:p@10.0.0.5/db",
        "postgresql://u:p@localhost.example.com/db",
        "postgresql://u:p@localhost/db?host=db.example.com",
        "postgresql://u:p@localhost/db?hostaddr=203.0.113.9",
        "postgresql://u:p@localhost/db?service=prod",
        "postgresql+psycopg:///db?host=db.example.com",
    ],
)
def test_remote_urls(url):
    assert not _target.parse_target(url).is_local


def test_libpq_environment_can_make_a_local_url_remote(monkeypatch):
    monkeypatch.setenv("PGHOSTADDR", "203.0.113.9")
    target = _target.parse_target(LOCAL)
    assert not target.is_local
    assert target.host == "203.0.113.9"


def test_local_write_needs_no_confirmation(monkeypatch):
    monkeypatch.setattr(settings, "database_url", LOCAL)
    monkeypatch.setattr("builtins.input", no_input)
    assert _target.resolve_target("local").database == "reelmind"


def test_remote_database_url_is_not_written_without_target_production(monkeypatch):
    monkeypatch.setattr(settings, "database_url", REMOTE)
    with pytest.raises(SystemExit, match="Refusing"):
        _target.resolve_target("local", "ep-abc.example.com")


def test_production_reads_only_its_own_variable(monkeypatch):
    with pytest.raises(SystemExit, match=_target.REMOTE_ENV):
        _target.resolve_target("production")
    monkeypatch.setenv(_target.REMOTE_ENV, REMOTE)
    assert _target.resolve_target("production", "ep-abc.example.com").database == "neondb"
    # The default target ignores the variable.
    monkeypatch.setattr(settings, "database_url", LOCAL)
    assert _target.resolve_target("local").database == "reelmind"


@pytest.mark.parametrize("typed", ["", "yes", "ep-abc", "EP-ABC.example.com", "ep-abc.example.com "])
def test_production_refuses_a_wrong_host(monkeypatch, typed):
    monkeypatch.setenv(_target.REMOTE_ENV, REMOTE)
    with pytest.raises(SystemExit, match="does not match"):
        _target.resolve_target("production", typed)
    monkeypatch.setattr("builtins.input", lambda prompt: typed)
    with pytest.raises(SystemExit, match="does not match"):
        _target.resolve_target("production")


def test_production_accepts_the_typed_host(monkeypatch):
    monkeypatch.setenv(_target.REMOTE_ENV, REMOTE)
    monkeypatch.setattr("builtins.input", lambda prompt: "ep-abc.example.com")
    assert not _target.resolve_target("production").is_local


def test_production_refuses_when_nobody_can_answer(monkeypatch):
    def closed(prompt):
        raise EOFError

    monkeypatch.setenv(_target.REMOTE_ENV, REMOTE)
    monkeypatch.setattr("builtins.input", closed)
    with pytest.raises(SystemExit, match="no confirmation"):
        _target.resolve_target("production")


def test_reading_production_needs_no_confirmation(monkeypatch):
    monkeypatch.setenv(_target.REMOTE_ENV, REMOTE)
    monkeypatch.setattr("builtins.input", no_input)
    assert _target.resolve_target("production", write=False).host == "ep-abc.example.com"


def test_script_sessions_use_the_chosen_database():
    sessions = _target.session_factory(_target.parse_target(REMOTE))
    url = sessions.kw["bind"].url
    assert (url.host, url.database, url.drivername) == ("ep-abc.example.com", "neondb", "postgresql+psycopg")


# --- credentials never reach the output -------------------------------------


def test_target_output_has_no_credentials(monkeypatch, capsys):
    monkeypatch.setenv(_target.REMOTE_ENV, REMOTE)
    target = _target.resolve_target("production", "ep-abc.example.com")
    shown = capsys.readouterr().out + repr(target)
    assert "ep-abc.example.com" in shown and "neondb" in shown
    for secret in (SECRET, "s3cr3t-P%40ss", "owner"):
        assert secret not in shown


def test_unreadable_url_is_not_echoed():
    with pytest.raises(SystemExit) as error:
        _target.parse_target(f"nonsense {SECRET}")
    assert SECRET not in str(error.value)
    assert error.value.__suppress_context__


def test_errors_are_redacted():
    url = _target.parse_target(REMOTE).url
    message = f'failed for user "owner" password {SECRET} url {REMOTE}\nsecond line'
    shown = _target.short_error(RuntimeError(message), url)
    assert SECRET not in shown and "s3cr3t" not in shown and '"owner"' not in shown
    assert "second line" not in shown


def test_password_goes_in_the_environment_not_the_command_line(monkeypatch):
    monkeypatch.setenv("PGHOSTADDR", "203.0.113.9")
    url = _target.parse_target(REMOTE).url
    assert SECRET not in " ".join(_pgtools.connection_args(url))
    env = _pgtools.child_env(url, is_local=False)
    assert env["PGPASSWORD"] == SECRET
    assert env["PGSSLMODE"] == "require"
    assert "PGHOSTADDR" not in env


def test_failed_tool_output_is_redacted(monkeypatch):
    def failing(args, **kwargs):
        return subprocess.CompletedProcess(args, 1, "", f"bad password {SECRET}")

    monkeypatch.setattr(subprocess, "run", failing)
    with pytest.raises(SystemExit) as error:
        _pgtools.run_tool(["pg_dump"], {}, _target.parse_target(REMOTE).url)
    assert SECRET not in str(error.value)


# --- restore safety ---------------------------------------------------------


@pytest.mark.parametrize("name", ["reelmind_restore_practice", "reelmind_restore_2026_12_27"])
def test_scratch_names_accepted(name):
    assert restore_db.check_scratch_name(name) == name


@pytest.mark.parametrize(
    "name",
    [
        "reelmind",
        "postgres",
        "reelmind_test",
        "reelmind_restore_",
        "Reelmind_restore_x",
        "reelmind_restore_X",
        "reelmind_restore_x\n",
        'reelmind_restore_x"; DROP DATABASE reelmind; --',
        "my_reelmind_restore_x",
        "reelmind_restore_" + "a" * 60,
    ],
)
def test_other_names_refused(name):
    with pytest.raises(SystemExit, match="Refusing"):
        restore_db.check_scratch_name(name)


def test_restore_refuses_a_remote_server(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "database_url", REMOTE)
    monkeypatch.setattr(restore_db, "admin_execute", lambda *a, **k: pytest.fail("connected"))
    with pytest.raises(SystemExit, match="local server"):
        restore_db.restore(tmp_path / "x.dump", "reelmind_restore_x")


def test_restore_refuses_an_existing_database_and_does_not_drop_it(monkeypatch, tmp_path):
    dump = tmp_path / "x.dump"
    dump.write_bytes(b"x")
    statements = []

    def fake_admin(url, statement, **params):
        statements.append(statement)
        return 1  # "yes, it exists"

    monkeypatch.setattr(settings, "database_url", LOCAL)
    monkeypatch.setattr(restore_db, "admin_execute", fake_admin)
    monkeypatch.setattr(restore_db, "find_tool", lambda name: name)
    with pytest.raises(SystemExit, match="already exists"):
        restore_db.restore(dump, "reelmind_restore_x", drop_after=True)
    assert len(statements) == 1


def test_table_names_from_a_listing():
    listing = (
        "; Archive created at 2026-12-27\n"
        "219; 1259 16398 TABLE public users postgres\n"
        "3500; 0 16398 TABLE DATA public users postgres\n"
        "220; 1259 16399 SEQUENCE public users_id_seq postgres\n"
    )
    assert backup_db.table_names(listing) == ["users"]


# --- genre repair and seeding -----------------------------------------------


def details(tmdb_id, title, genres):
    return {"id": tmdb_id, "title": title, "genres": genres, "release_date": "2020-01-01"}


class ScriptTMDB(FakeTMDB):
    """FakeTMDB plus the calls only the scripts make. It also checks that no
    database transaction is open while "the network" is being used."""

    def __init__(self, db, popular=(), **kwargs):
        super().__init__(**kwargs)
        self.db = db
        self.popular_films = list(popular)

    def _maybe_fail(self):
        assert not self.db.in_transaction(), "a transaction was open during a TMDB call"
        super()._maybe_fail()

    def genres(self):
        self.calls.append(("genres",))
        self._maybe_fail()
        return [DRAMA]

    def popular(self, page):
        self.calls.append(("popular", page))
        self._maybe_fail()
        return self.popular_films


def genre_names(db, tmdb_id):
    query = (
        select(Genre.name)
        .join(MovieGenre, MovieGenre.genre_id == Genre.id)
        .join(Movie, Movie.id == MovieGenre.movie_id)
        .where(Movie.tmdb_id == tmdb_id)
    )
    return list(db.scalars(query))


def run_repair(db, tmdb, **kwargs):
    return repair_genres.repair(lambda: nullcontext(db), tmdb, _target.parse_target(LOCAL).url, **kwargs)


def test_dry_run_lists_and_changes_nothing(db, capsys):
    add_movie(db, "Bare film", tmdb_id=901)
    add_movie(db, "Tagged film", genres=["Comedy"], tmdb_id=902)
    db.commit()

    summary = run_repair(db, None, dry_run=True)

    assert summary["found"] == 1
    out = capsys.readouterr().out
    assert "Bare film" in out and "Tagged film" not in out
    assert genre_names(db, 901) == []


def test_repair_continues_past_a_failure_and_is_idempotent(db):
    add_movie(db, "Gone from TMDB", tmdb_id=911)
    add_movie(db, "Broken data", tmdb_id=912)
    add_movie(db, "Fixable", tmdb_id=913)
    add_movie(db, "No genres anywhere", tmdb_id=914)
    add_movie(db, "Tagged film", genres=["Comedy"], tmdb_id=915)
    db.commit()
    tmdb = ScriptTMDB(
        db,
        details_by_id={
            912: {"id": 912},  # no title: saving it fails
            913: details(913, "Fixable", [DRAMA]),
            914: details(914, "No genres anywhere", []),
        },
    )

    summary = run_repair(db, tmdb)

    assert summary == {"found": 4, "repaired": 1, "no_genres_on_tmdb": 1, "failed": 2}
    assert genre_names(db, 913) == ["Drama"]
    assert ("details", 915) not in tmdb.calls
    assert run_repair(db, tmdb)["found"] == 3  # the fixed film is not fetched again


def test_seed_never_holds_a_transaction_during_tmdb_calls(db, monkeypatch):
    monkeypatch.setattr(seed_tmdb, "WORKERS", 1)
    add_movie(db, "Stored earlier", tmdb_id=921)
    db.commit()
    # With one worker and a fake that answers at once, the check inside
    # ScriptTMDB runs between the main thread's writes and commits.
    tmdb = ScriptTMDB(
        db,
        popular=[{"id": 922, "poster_path": "/p.jpg"}],
        details_by_id={922: details(922, "Popular", [DRAMA])},
    )
    tmdb.details_by_id[921] = details(921, "Stored earlier", [DRAMA])
    fetched = []
    monkeypatch.setattr(seed_tmdb, "ThreadPoolExecutor", lambda max_workers: nullcontext(LazyPool(fetched)))

    assert seed_tmdb.seed(lambda: nullcontext(db), tmdb, pages=1) == (2, 0)
    assert fetched == [922, 921]
    assert not db.in_transaction()
    assert genre_names(db, 921) == ["Drama"]


class LazyPool:
    """map() in this thread, one item at a time, so each fetch happens right
    after the previous film was written."""

    def __init__(self, seen):
        self.seen = seen

    def map(self, function, items):
        for item in items:
            self.seen.append(item)
            yield function(item)


# --- with a real server -----------------------------------------------------


def major_version(tool):
    out = subprocess.run([tool, "--version"], capture_output=True, text=True, check=True).stdout  # noqa: S603
    return int(out.split()[2].split(".")[0])


def test_backup_and_restore_round_trip(engine, tmp_path):
    try:
        pg_dump = _pgtools.find_tool("pg_dump")
    except SystemExit:
        pytest.skip("PostgreSQL command-line tools are not installed")
    with engine.connect() as conn:
        server = int(conn.scalar(text("SHOW server_version_num"))) // 10000
    if major_version(pg_dump) < server:
        pytest.skip("pg_dump is older than the server")

    name = f"reelmind_restore_{engine.url.database}"
    target = _target.parse_target(engine.url.render_as_string(hide_password=False))
    with Session(engine) as db:
        try:
            # SQL, not the models: only the columns this test needs.
            user_id = db.scalar(
                text(
                    "INSERT INTO users (username, email, password_hash) "
                    "VALUES ('backup_user', 'backup@example.com', 'x') RETURNING id"
                )
            )
            movie_id = db.scalar(text("INSERT INTO movies (title, tmdb_id) VALUES ('Backed up', 931) RETURNING id"))
            ids = {"u": user_id, "m": movie_id}
            db.execute(text("INSERT INTO ratings (user_id, movie_id, rating) VALUES (:u, :m, 8)"), ids)
            db.execute(text("INSERT INTO movie_reactions (user_id, movie_id, value) VALUES (:u, :m, 1)"), ids)
            db.commit()

            path, tables = backup_db.backup(target, tmp_path)
            assert "movies" in tables and list(tmp_path.iterdir()) == [path]

            report = restore_db.restore(path, name, drop_after=True)
            assert report["problems"] == []
            # Triggers must not count the restored rows a second time.
            assert report["mismatched"] == []
            assert report["counts"]["ratings"] == 1 and report["counts"]["movies"] == 1

            # And the check does notice a wrong counter.
            db.execute(text("UPDATE movies SET rating_count = 2 WHERE id = :m"), ids)
            db.commit()
            assert restore_db.verify(engine.url)["mismatched"] == [ids["m"]]
        finally:
            db.rollback()
            db.execute(text("DELETE FROM users WHERE email = 'backup@example.com'"))
            db.execute(text("DELETE FROM movies WHERE tmdb_id = 931"))
            db.commit()


def test_migrations_give_up_on_a_busy_table(engine, monkeypatch):
    """env.py sets lock_timeout, so a blocked migration fails after 5 s."""
    monkeypatch.setattr(settings, "database_url", engine.url.render_as_string(hide_password=False))
    config = Config(str(Path(__file__).parent.parent / "alembic.ini"))
    with engine.connect() as blocker:
        blocker.execute(text("LOCK TABLE alembic_version IN ACCESS EXCLUSIVE MODE"))
        # If the setting is ever lost, release the lock so the test can't hang.
        blocker.execute(text("SET LOCAL idle_in_transaction_session_timeout = '20s'"))
        started = time.monotonic()
        with pytest.raises(OperationalError, match="lock timeout"):
            command.upgrade(config, "head")
    assert 4 < time.monotonic() - started < 15
