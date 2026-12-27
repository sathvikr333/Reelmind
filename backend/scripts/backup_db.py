"""Back up a ReelMind database to one file (pg_dump's custom format).

Run from backend/ (venv active):
    python -m scripts.backup_db                        # local database
    python -m scripts.backup_db --target production    # REELMIND_REMOTE_DATABASE_URL
    python -m scripts.backup_db --out D:\\backups

The file goes to ~/ReelMind-backups (outside the repo). It holds email
addresses and password hashes: keep it private and never commit it.

pg_dump must be at least as new as the SERVER's major version (PostgreSQL 17
tools can't dump an 18 server). Set PG_BIN to choose which tools to use.

The checks here show the file is complete and readable. Only a restore proves
it can be used: see scripts/restore_db.py.
"""

import argparse
import os
import re
from datetime import datetime
from pathlib import Path

from scripts._pgtools import child_env, connection_args, find_tool, run_tool
from scripts._target import Target, add_target_arguments, resolve_target

DEFAULT_DIR = Path.home() / "ReelMind-backups"
REPO_ROOT = Path(__file__).resolve().parents[2]
# A pg_restore --list line: "219; 1259 16398 TABLE public users postgres"
TABLE_LINE = re.compile(r"^\d+; \d+ \d+ TABLE (?!DATA )\S+ (\S+)", re.MULTILINE)


def table_names(listing: str) -> list[str]:
    return TABLE_LINE.findall(listing)


def backup(target: Target, out_dir: Path) -> tuple[Path, list[str]]:
    """Dump the database, check the file, and return (path, table names)."""
    pg_dump, pg_restore = find_tool("pg_dump"), find_tool("pg_restore")
    out_dir = out_dir.expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    if out_dir.is_relative_to(REPO_ROOT):
        print("Warning: this folder is inside the repository. A backup holds private data: don't commit it.")

    where = "local" if target.is_local else "remote"
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    final = out_dir / f"reelmind-{where}-{target.database}-{stamp}.dump"
    partial = final.with_name(final.name + ".partial")  # never leave a half file that looks good
    env = child_env(target.url, is_local=target.is_local)
    try:
        run_tool(
            [pg_dump, "--format=custom", f"--file={partial}", *connection_args(target.url), target.database],
            env,
            target.url,
        )
        tables = table_names(run_tool([pg_restore, "--list", str(partial)], env, target.url))
        if "alembic_version" not in tables:
            raise SystemExit("The backup has no alembic_version table: is this a ReelMind database?")
        # Unpack the whole file to nowhere: --list alone only reads its index.
        run_tool([pg_restore, f"--file={os.devnull}", str(partial)], env, target.url)
        partial.replace(final)
    finally:
        partial.unlink(missing_ok=True)
    return final, tables


def main() -> None:
    parser = argparse.ArgumentParser(description="Back up a ReelMind database.")
    parser.add_argument("--out", type=Path, default=DEFAULT_DIR, help=f"folder (default {DEFAULT_DIR})")
    add_target_arguments(parser)
    args = parser.parse_args()

    # Reading only, so no host confirmation.
    target = resolve_target(args.target, args.confirm_host, write=False)
    path, tables = backup(target, args.out)
    print(f"Backup written and checked: {path}")
    print(f"Size: {path.stat().st_size / 1024:.1f} KiB, tables: {len(tables)}")


if __name__ == "__main__":
    main()
