"""Row-level security: the database itself refuses other people's rows.

Every route already filters on the signed-in user. This is the second lock:
if a route forgets to, PostgreSQL still only gives and changes what this
person may see and change. It is no protection against SQL injection: whoever
can run their own SQL can also switch back. Bound parameters are.

How. Our database user owns the tables, and owners aren't subject to
policies. So at the start of every transaction of an ordinary request we
switch to a weaker role, `reelmind_app`, and say who is asking:

    SELECT set_config('role', 'reelmind_app', true), set_config('app.user_id', '42', true)

`true` = until the end of this transaction, so nothing is left behind on the
pooled connection for the next visitor. The rules are in the migration
"row-level security" (policies) and in GRANTS below (which tables and columns
that role may touch at all). It can't read password hashes, sessions, emailed
links or two-factor secrets.

Who doesn't switch:
- routes that work ON those secrets (sign-in, password, two-factor): they
  declare Depends(trusted);
- creating a group and handing it over: for a moment nobody, or the wrong
  person, is its owner;
- the job worker and the scripts, which work for everybody.

ROW_SECURITY=false switches it off, without a deploy, should it ever get in
the way.
"""

from fastapi import Depends
from sqlalchemy import event, func, select, text, true
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db

ROLE = "reelmind_app"
TRUSTED = "trusted"
_KEY = "row_security"  # in session.info: a user id (0 = a guest), or TRUSTED

_ENTER = text("SELECT set_config('role', :role, true), set_config('app.user_id', :user_id, true)")


def _enter(connection: Connection, user_id: int) -> None:
    connection.execute(_ENTER, {"role": ROLE, "user_id": str(user_id)})


@event.listens_for(Session, "after_begin")
def _at_the_start_of_each_transaction(session: Session, _transaction, connection: Connection) -> None:
    who = session.info.get(_KEY)
    if who is not None and who != TRUSTED:
        _enter(connection, who)


def act_as(db: Session, user_id: int = 0) -> None:
    """From now on this session is that person's (0: a guest's)."""
    if not settings.row_security or db.info.get(_KEY) in (user_id, TRUSTED):
        return
    db.info[_KEY] = user_id
    if db.in_transaction():
        _enter(db.connection(), user_id)


def opened(db: Session, owner_id: int, sections: list[str]) -> None:
    """Only app/privacy.py calls this, after checking that these sections of
    this person are open to whoever is asking: saves checking every row."""
    if sections and db.info.get(_KEY, TRUSTED) != TRUSTED:
        db.execute(select(*(func.set_config(f"app.opened_{s}", str(owner_id), true()) for s in sections)))


def leave(db: Session) -> None:
    if db.info.pop(_KEY, TRUSTED) != TRUSTED and db.in_transaction():
        db.connection().execute(_ENTER, {"role": "none", "user_id": ""})


def trusted(db: Session = Depends(get_db)) -> None:
    """Dependency: this route needs the tables the weak role can't use. Every
    query in it must be checked with that in mind."""
    leave(db)
    db.info[_KEY] = TRUSTED


# What the role may touch at all. A table that isn't here can't be used by
# ordinary routes: a new one fails in the tests until somebody decides.
ALL = "SELECT, INSERT, UPDATE, DELETE"
GRANTS = {
    # The public catalogue. Triggers update a film's counters as this role.
    "movies": "SELECT, INSERT, UPDATE",
    "genres": "SELECT, INSERT, UPDATE",
    "movie_genres": "SELECT, INSERT, DELETE",
    # Guarded by policies
    "ratings": ALL,
    "reviews": ALL,
    "movie_reactions": ALL,
    "watchlist": ALL,
    "diary": ALL,
    "deleted_items": ALL,
    "idempotency_keys": ALL,
    "connections": ALL,
    "blocks": ALL,
    "notifications": ALL,
    "groups": ALL,
    "group_members": ALL,
    "group_invitations": ALL,
    "group_bans": ALL,
    "group_movies": ALL,
    "group_movie_votes": ALL,
    "group_events": ALL,
    # Bookkeeping. The keys of the first hold emails and addresses, for a day.
    "rate_limit_hits": ALL,
    "feature_flags": "SELECT",
    "jobs": "SELECT, INSERT",
}
HIDDEN_USER_COLUMNS = {"password_hash"}
# Changing these needs a password or an emailed link: trusted routes only.
FIXED_USER_COLUMNS = {"id", "email", "email_verified_at", "password_hash", "token_version", "created_at"}


def prepare(connection: Connection) -> None:
    """Create the role and give it its rights. Safe to repeat: it runs after
    every migration (migrations/env.py), so also after a backup was restored
    on another server, where the role doesn't exist yet."""
    if connection.scalar(text("SELECT to_regprocedure('app_user_id()')")) is None:
        return  # a database from before row-level security
    # Roles belong to the whole server: another start may be creating it too.
    connection.exec_driver_sql(f"""
        DO $$ BEGIN
            CREATE ROLE {ROLE} NOLOGIN;
        EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
        END $$""")
    connection.exec_driver_sql(f"""
        DO $$ BEGIN
            IF NOT pg_has_role(current_user, '{ROLE}', 'SET') THEN
                GRANT {ROLE} TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
            END IF;
        END $$""")
    connection.exec_driver_sql(f"GRANT USAGE ON SCHEMA public TO {ROLE}")
    connection.exec_driver_sql(f"REVOKE ALL ON ALL TABLES IN SCHEMA public FROM {ROLE}")
    connection.exec_driver_sql(f"GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO {ROLE}")
    existing = set(connection.scalars(text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")))
    for table, rights in GRANTS.items():
        if table in existing:
            connection.exec_driver_sql(f'GRANT {rights} ON "{table}" TO {ROLE}')
    columns = connection.scalars(
        text(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = 'users' ORDER BY ordinal_position"
        )
    ).all()
    for right, without in (("SELECT", HIDDEN_USER_COLUMNS), ("UPDATE", FIXED_USER_COLUMNS)):
        listed = ", ".join(f'"{c}"' for c in columns if c not in without)
        connection.exec_driver_sql(f"GRANT {right} ({listed}) ON users TO {ROLE}")
