"""Bring the database up to date, safely, before the API starts.

    python -m scripts.migrate

What `alembic upgrade head` alone gets wrong in production:

1. Rolling back. If the last release added a migration and we go back to the
   release before it, the old code has never heard of that version: Alembic
   stops, the API doesn't start, and the rollback itself fails. Our migrations
   only add things (docs/ARCHITECTURE.md), so older code runs fine on a newer
   database: leave the database alone and start.
2. Two servers starting at once would both migrate. An advisory lock (a lock
   on a number, not on a table) makes the second wait, and find nothing to do.
3. A busy table. A migration that can't get its lock within 5 seconds gives
   up, so the site isn't blocked (migrations/env.py). Here it is tried again.
"""

import time
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from alembic.util import CommandError
from sqlalchemy import create_engine, inspect, pool, text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import OperationalError

from app.config import settings

LOCK = 7_305_112  # any number, as long as only this script uses it
TRIES = 4
WAIT = 10  # seconds between tries


def alembic_config() -> Config:
    return Config(str(Path(__file__).parents[1] / "alembic.ini"))


def unknown_versions(conn: Connection, config: Config) -> list[str]:
    """Versions the database is at that this code has no migration for."""
    if not inspect(conn).has_table("alembic_version"):
        return []  # a new, empty database
    scripts = ScriptDirectory.from_config(config)
    unknown = []
    for version in conn.scalars(text("SELECT version_num FROM alembic_version")):
        try:
            scripts.get_revision(version)
        except CommandError:
            unknown.append(version)
    return unknown


def migrate(url: str | None = None) -> str:
    """Returns "newer" when the database was left alone, else "head"."""
    config = alembic_config()
    engine = create_engine(url or settings.database_url, poolclass=pool.NullPool)
    try:
        with engine.connect() as conn:
            # Held until this connection closes, even if we crash.
            conn.execute(text("SELECT pg_advisory_lock(:n)"), {"n": LOCK})
            conn.commit()
            if unknown := unknown_versions(conn, config):
                print(
                    f"The database is at {', '.join(unknown)}, newer than this code: left as it is. "
                    "Expected after a rollback; otherwise, check that this is the right database."
                )
                return "newer"
            conn.exec_driver_sql("SET lock_timeout = '5s'")
            conn.commit()
            config.attributes["connection"] = conn
            for attempt in range(1, TRIES + 1):
                try:
                    command.upgrade(config, "head")
                    conn.commit()
                    break
                except OperationalError as error:
                    conn.rollback()
                    # 55P03 = lock_not_available, 40P01 = deadlock with the version
                    # that is still serving. Anything else won't fix itself.
                    if getattr(error.orig, "sqlstate", None) not in ("55P03", "40P01") or attempt == TRIES:
                        raise
                    print(f"A table is busy: trying again in {WAIT} s ({attempt} of {TRIES}).")
                    time.sleep(WAIT)
            print("The database is up to date.")
            return "head"
    finally:
        engine.dispose()


if __name__ == "__main__":
    migrate()
