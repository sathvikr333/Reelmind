"""Restore a backup into a scratch database and check it.

Run from backend/ (venv active):
    python -m scripts.restore_db <file.dump> --drop-after              # practice restore
    python -m scripts.restore_db <file.dump> --db reelmind_restore_x   # keep it for inspection

On purpose, this script can only CREATE a new database named
reelmind_restore_... on a LOCAL server. It can't overwrite the real database
or reach production. See README > Backups for how to recover production.

Restoring runs whatever SQL is in the file: only restore backups you made.
pg_restore must be at least as new as the pg_dump that wrote the file.
"""

import argparse
import re
from pathlib import Path

from sqlalchemy import create_engine, pool, text
from sqlalchemy.engine import URL

from app.config import settings
from scripts._pgtools import child_env, connection_args, find_tool, run_tool
from scripts._target import Target, parse_target

SCRATCH_NAME = re.compile(r"reelmind_restore_[a-z0-9_]+")
# Films whose stored counters differ from a real count of the rows.
COUNTER_MISMATCHES = """
SELECT m.id
FROM movies m
LEFT JOIN (SELECT movie_id, count(*) n, sum(rating) total FROM ratings GROUP BY movie_id) r ON r.movie_id = m.id
LEFT JOIN (SELECT movie_id, count(*) n FROM reviews GROUP BY movie_id) v ON v.movie_id = m.id
LEFT JOIN (SELECT movie_id, count(*) FILTER (WHERE value = 1) likes, count(*) FILTER (WHERE value = -1) dislikes
           FROM movie_reactions GROUP BY movie_id) x ON x.movie_id = m.id
WHERE m.rating_count <> coalesce(r.n, 0) OR m.rating_sum <> coalesce(r.total, 0)
   OR m.review_count <> coalesce(v.n, 0)
   OR m.like_count <> coalesce(x.likes, 0) OR m.dislike_count <> coalesce(x.dislikes, 0)
ORDER BY m.id
"""
COUNTER_TRIGGERS = {"ratings_counters", "reviews_counters", "movie_reactions_counters"}


def check_scratch_name(name: str) -> str:
    # 63 is Postgres's name limit; longer names are silently cut off.
    if not SCRATCH_NAME.fullmatch(name) or len(name) > 63:
        raise SystemExit(
            "Refusing: the database name must be reelmind_restore_ followed by "
            "lower-case letters, digits or underscores (63 characters at most)."
        )
    return name


def local_server() -> Target:
    server = parse_target(settings.database_url)
    if not server.is_local:
        raise SystemExit("Refusing: restores only go to a local server, and DATABASE_URL points at a remote one.")
    return server


def admin_execute(url: URL, statement: str, **params):
    """Run one statement in the 'postgres' database, outside a transaction
    (CREATE/DROP DATABASE require that)."""
    engine = create_engine(url.set(database="postgres"), isolation_level="AUTOCOMMIT", poolclass=pool.NullPool)
    try:
        with engine.connect() as conn:
            result = conn.execute(text(statement), params)
            return result.scalar() if result.returns_rows else None
    finally:
        engine.dispose()


def verify(url: URL) -> dict:
    """Check a restored database; return what was found."""
    engine = create_engine(url, poolclass=pool.NullPool)
    try:
        with engine.connect() as conn:
            versions = list(conn.scalars(text("SELECT version_num FROM alembic_version")))
            tables = list(
                conn.scalars(
                    text(
                        "SELECT table_name FROM information_schema.tables "
                        "WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"
                    )
                )
            )
            quote = conn.dialect.identifier_preparer.quote
            # S608: table names come from the database's own catalog, quoted.
            counts = {t: conn.scalar(text(f"SELECT count(*) FROM public.{quote(t)}")) for t in tables}  # noqa: S608
            mismatched = list(conn.scalars(text(COUNTER_MISMATCHES)))
            triggers = set(conn.scalars(text("SELECT tgname FROM pg_trigger WHERE NOT tgisinternal")))
    finally:
        engine.dispose()

    problems = []
    if not versions:
        problems.append("alembic_version is empty")
    if mismatched:
        problems.append(f"counters are wrong on {len(mismatched)} film(s), ids {mismatched[:10]}")
    if missing := COUNTER_TRIGGERS - triggers:
        problems.append(f"missing triggers: {', '.join(sorted(missing))}")
    return {"versions": versions, "counts": counts, "mismatched": mismatched, "problems": problems}


def restore(dump: Path, name: str, *, drop_after: bool = False) -> dict:
    """Create `name`, restore the file into it, verify, optionally drop it."""
    check_scratch_name(name)
    server = local_server()
    if not dump.is_file():
        raise SystemExit(f"Backup file not found: {dump}")
    pg_restore = find_tool("pg_restore")

    if admin_execute(server.url, "SELECT 1 FROM pg_database WHERE datname = :name", name=name):
        raise SystemExit(f"Refusing: database '{name}' already exists. Drop it yourself or pick another name.")
    admin_execute(server.url, f'CREATE DATABASE "{name}" TEMPLATE template0')  # name validated above
    print(f"Created scratch database '{name}' on host '{server.host}'.")
    url = server.url.set(database=name)
    try:
        run_tool(
            [
                pg_restore,
                "--no-owner",
                "--no-privileges",
                "--exit-on-error",
                f"--dbname={name}",
                *connection_args(url),
                str(dump.resolve()),
            ],
            child_env(url, is_local=True),
            url,
        )
        return verify(url)
    finally:
        # Only ever drops the database this run created.
        if drop_after:
            admin_execute(server.url, f'DROP DATABASE "{name}" WITH (FORCE)')
            print(f"Dropped scratch database '{name}'.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Restore a backup into a local scratch database and check it.")
    parser.add_argument("dump", type=Path, help="file written by scripts.backup_db")
    parser.add_argument("--db", default="reelmind_restore_practice", help="must start with reelmind_restore_")
    parser.add_argument("--drop-after", action="store_true", help="drop the scratch database after checking it")
    args = parser.parse_args()

    report = restore(args.dump, args.db, drop_after=args.drop_after)
    print(f"Migration version: {', '.join(report['versions']) or 'none'}")
    print("Rows per table:")
    for table, count in report["counts"].items():
        print(f"  {table:<24}{count:>8}")
    print(f"Films with wrong counters: {len(report['mismatched'])}")
    if report["problems"]:
        raise SystemExit("RESTORE CHECK FAILED: " + "; ".join(report["problems"]))
    print("Restore check passed.")


if __name__ == "__main__":
    main()
