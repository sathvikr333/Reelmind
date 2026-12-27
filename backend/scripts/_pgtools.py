"""Finding and running PostgreSQL's command-line tools."""

import os
import shutil
import subprocess
from pathlib import Path

from sqlalchemy.engine import URL

from scripts._target import redact

WINDOWS_BIN = Path(r"C:\Program Files\PostgreSQL\17\bin")
# URL query settings and the environment variables libpq reads them from.
QUERY_TO_ENV = {
    "sslmode": "PGSSLMODE",
    "sslrootcert": "PGSSLROOTCERT",
    "channel_binding": "PGCHANNELBINDING",
    "host": "PGHOST",
    "hostaddr": "PGHOSTADDR",
    "service": "PGSERVICE",
}


def find_tool(name: str) -> str:
    """Path of pg_dump/pg_restore: PG_BIN, then PATH, then the Windows default."""
    if pg_bin := os.environ.get("PG_BIN"):
        found = shutil.which(name, path=pg_bin)
        if not found:
            raise SystemExit(f"{name} was not found in PG_BIN ({pg_bin}).")
        return found
    found = shutil.which(name) or shutil.which(name, path=str(WINDOWS_BIN))
    if not found:
        raise SystemExit(f"{name} was not found. Add PostgreSQL's bin folder to PATH or set PG_BIN.")
    return found


def child_env(url: URL, *, is_local: bool) -> dict[str, str]:
    """The environment for pg_dump/pg_restore. The password goes here, never
    on the command line, where other programs could read it."""
    env = os.environ.copy()
    # Settings left in the shell must not redirect the connection.
    for name in ("PGPASSWORD", "PGDATABASE", "PGUSER", "PGPORT", *QUERY_TO_ENV.values()):
        env.pop(name, None)
    if url.password:
        env["PGPASSWORD"] = str(url.password)
    if not is_local:
        env["PGSSLMODE"] = "require"  # never send data over an unencrypted link
    for key, name in QUERY_TO_ENV.items():
        if value := url.query.get(key):
            env[name] = str(value)
    return env


def connection_args(url: URL) -> list[str]:
    args = ["--no-password"]  # fail instead of waiting for a prompt
    for flag, value in (("--host", url.host), ("--port", url.port), ("--username", url.username)):
        if value:
            args.append(f"{flag}={value}")
    return args


def run_tool(args: list[str], env: dict[str, str], url: URL) -> str:
    """Run a tool and return its output; stop with a redacted message on failure."""
    result = subprocess.run(args, env=env, capture_output=True, text=True, errors="replace")  # noqa: S603
    if result.returncode != 0:
        name = Path(args[0]).stem
        raise SystemExit(f"{name} failed (exit {result.returncode}):\n{redact(result.stderr.strip(), url)}")
    return result.stdout
