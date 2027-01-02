"""Which database is a script about to write to?

Every script that touches a database asks this module first, so production
data can't be changed by accident:

- By default (`--target local`) a script uses DATABASE_URL from backend/.env,
  and refuses to write if that URL points at another computer.
- `--target production` uses REELMIND_REMOTE_DATABASE_URL instead. Alembic,
  the API and pytest never read that variable, so having it set in a shell
  can't make any of them touch production.
- `--target staging` uses REELMIND_STAGING_DATABASE_URL.
- Writing to either also needs the host name typed back (or `--confirm-host`).

Only the host and database name are ever printed, never the user name or
password.
"""

import argparse
import os
from dataclasses import dataclass, field
from urllib.parse import quote, quote_plus

from sqlalchemy import create_engine
from sqlalchemy.engine import URL, make_url
from sqlalchemy.orm import Session, sessionmaker

from app.config import Settings, settings

REMOTE_ENV = "REELMIND_REMOTE_DATABASE_URL"
REMOTES = {"production": REMOTE_ENV, "staging": "REELMIND_STAGING_DATABASE_URL"}
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


@dataclass(frozen=True)
class Target:
    # repr=False: printing a Target (or a traceback showing one) hides the URL.
    url: URL = field(repr=False)
    host: str
    database: str
    is_local: bool

    @property
    def label(self) -> str:
        kind = "LOCAL" if self.is_local else "REMOTE"
        return f"{kind} database '{self.database}' on host '{self.host}'"


def parse_target(url: str) -> Target:
    """Classify a database URL as local or remote."""
    try:
        parsed = make_url(Settings.use_psycopg_driver(url.strip()))
    except Exception:
        # "from None": the original message would quote the URL, password and all.
        raise SystemExit("The database URL could not be read. Check its format (it is not shown here).") from None

    host = parsed.host or ""
    # libpq lets ?host=, ?hostaddr=, ?service= or PG* variables send the
    # connection somewhere other than the host written in the URL.
    overrides = [parsed.query.get(key) for key in ("host", "hostaddr")]
    overrides.append(os.environ.get("PGHOSTADDR"))
    if not host:
        overrides.append(os.environ.get("PGHOST"))
    overrides = [str(value) for value in overrides if value]
    hidden = bool(parsed.query.get("service") or os.environ.get("PGSERVICE"))

    is_local = not hidden and all(h.lower() in LOCAL_HOSTS for h in [host or "localhost", *overrides])
    if not is_local:
        # Show (and ask the operator to type) where the connection really goes.
        remote = [h for h in [*overrides, host] if h and h.lower() not in LOCAL_HOSTS]
        host = remote[0] if remote else "(set by a connection service)"
    return Target(url=parsed, host=host or "localhost", database=parsed.database or "", is_local=is_local)


def add_target_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--target",
        choices=["local", *REMOTES],
        default="local",
        help=f"local = DATABASE_URL from .env (default); production or staging = the "
        f"{REMOTE_ENV} or {REMOTES['staging']} variable",
    )
    parser.add_argument(
        "--confirm-host",
        metavar="HOST",
        help="for unattended runs against a remote database: the exact database host name",
    )


def resolve_target(target: str = "local", confirm_host: str | None = None, *, write: bool = True) -> Target:
    """Pick the database, show it, and stop unless using it is allowed.

    write=False is for reading only (a backup, a dry run): no confirmation."""
    if target in REMOTES:
        url = os.environ.get(REMOTES[target], "").strip()
        if not url:
            raise SystemExit(f"--target {target} needs the {REMOTES[target]} environment variable.")
        chosen = parse_target(url)
        production = os.environ.get(REMOTE_ENV, "").strip()
        if target == "staging" and production:
            real = parse_target(production)
            if (real.host, real.database) == (chosen.host, chosen.database):
                raise SystemExit("Refusing: the staging and the production address are the same database.")
    else:
        chosen = parse_target(settings.database_url)

    print(f"Target: {chosen.label}")
    if not write:
        return chosen
    if target not in REMOTES:
        if not chosen.is_local:
            raise SystemExit(
                "Refusing to write: DATABASE_URL points at a remote server. "
                f"Put that address in {REMOTE_ENV} and use --target production."
            )
        return chosen

    if confirm_host is None:
        try:
            confirm_host = input(f"This WRITES to {target}. Type the host name ({chosen.host}) to continue: ")
        except EOFError:
            raise SystemExit("Refusing to write: no confirmation. Pass --confirm-host.") from None
    if confirm_host != chosen.host:
        raise SystemExit("Refusing to write: the host name does not match.")
    return chosen


def session_factory(target: Target) -> sessionmaker[Session]:
    """Sessions on the chosen database. Scripts must not use app.database's
    engine: it is always built from DATABASE_URL."""
    engine = create_engine(target.url, pool_pre_ping=True)
    return sessionmaker(bind=engine, autoflush=False)


def redact(text: str, url: URL) -> str:
    """Remove the password and user name from text that will be printed."""
    password = str(url.password or "")
    secrets = [password, quote(password, safe=""), quote_plus(password)] if password else []
    for secret in sorted(set(secrets), key=len, reverse=True):
        text = text.replace(secret, "***")
    if url.username:
        for quoted in (f'"{url.username}"', f"'{url.username}'", f"{url.username}@"):
            text = text.replace(quoted, "***")
    return text


def short_error(error: Exception, url: URL) -> str:
    """One safe line about an exception: its type and first line of text."""
    lines = str(error).splitlines()
    return redact(f"{type(error).__name__}: {lines[0] if lines else ''}", url)
