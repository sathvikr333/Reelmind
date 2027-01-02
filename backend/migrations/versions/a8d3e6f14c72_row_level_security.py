"""row-level security

Who may see and change which rows; app/rls.py explains how it is used. The
owner of the tables isn't subject to policies, so older versions of the API,
scripts and backups work as before.

The policies name no role: a backup can then be restored on a server where
the role doesn't exist yet.

Revision ID: a8d3e6f14c72
Revises: f27a9c51d0b8
Create Date: 2026-12-28 23:40:00

"""

from collections.abc import Sequence

from alembic import op

revision: str = "a8d3e6f14c72"
down_revision: str | Sequence[str] | None = "f27a9c51d0b8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# SECURITY DEFINER: these look with the owner's eyes (a policy on `users` must
# not start checking policies on `users`). search_path is fixed, with
# pg_temp named last (unnamed, it would come first), so nobody can make them
# read a table of their own. They answer only about the person
# asking, whom the caller can't choose.
FUNCTIONS = """
CREATE FUNCTION app_user_id() RETURNS integer LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::integer $$;

-- Whose section app/privacy.py has just found open to me (rls.opened). Asking
-- app_open_to_me() again for each of their 2,000 diary entries takes 60 ms.
CREATE FUNCTION app_opened(section text) RETURNS integer LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT nullif(current_setting('app.opened_' || section, true), '')::integer $$;

-- The same rule as app/privacy.py. A test compares the two.
CREATE FUNCTION app_open_to_me(owner_id integer, section text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT owner_id = app_user_id() OR coalesce((
        SELECT bool_and(rule = 'public' OR (rule = 'connections' AND EXISTS (
                SELECT 1 FROM connections c
                WHERE c.status = 'accepted'
                  AND c.user_low_id = least(owner_id, app_user_id())
                  AND c.user_high_id = greatest(owner_id, app_user_id()))))
        FROM users u, unnest(ARRAY[u.profile_visibility, CASE section
                WHEN 'watchlist' THEN u.watchlist_visibility
                WHEN 'watched' THEN u.watched_visibility
                WHEN 'reviews' THEN u.reviews_visibility
                ELSE 'private' END]) AS rule
        WHERE u.id = owner_id
    ), false) AND NOT EXISTS (
        SELECT 1 FROM blocks b
        WHERE (b.blocker_id = owner_id AND b.blocked_id = app_user_id())
           OR (b.blocker_id = app_user_id() AND b.blocked_id = owner_id))
$$;

CREATE FUNCTION app_my_groups(at_least integer DEFAULT 1) RETURNS SETOF integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT group_id FROM group_members
    WHERE user_id = app_user_id()
      AND CASE role WHEN 'owner' THEN 3 WHEN 'admin' THEN 2 ELSE 1 END >= at_least
$$;

CREATE FUNCTION app_my_invitations() RETURNS SETOF integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT group_id FROM group_invitations WHERE invitee_id = app_user_id()
$$;
"""

ME = "(SELECT app_user_id())"
MINE = f"user_id = {ME}"
IN_GROUP = "group_id IN (SELECT app_my_groups())"
ADMIN = "group_id IN (SELECT app_my_groups(2))"
OWNER = "group_id IN (SELECT app_my_groups(3))"
IN_PAIR = f"{ME} IN (user_low_id, user_high_id)"
BANNED = f"EXISTS (SELECT 1 FROM group_bans b WHERE b.group_id = group_members.group_id AND b.user_id = {ME})"  # noqa: S608
# The policy on `groups` applies inside: public, mine, or I'm invited.
SEES_GROUP = "EXISTS (SELECT 1 FROM groups g WHERE g.id = group_id)"
VOTE_IN_GROUP = "EXISTS (SELECT 1 FROM group_movies gm WHERE gm.id = group_movie_id)"
VOTE_IN_MY_CARE = f"EXISTS (SELECT 1 FROM group_movies gm WHERE gm.id = group_movie_id AND gm.{ADMIN})"  # noqa: S608


def open_section(section: str) -> str:
    # In this order: the cheap questions first.
    return f"{MINE} OR user_id = (SELECT app_opened('{section}')) OR app_open_to_me(user_id, '{section}')"


# table -> {command: (USING, WITH CHECK)}. SELECT ... FOR UPDATE needs the
# UPDATE rule's USING; a changed row must also pass WITH CHECK.
POLICIES: dict[str, dict[str, tuple[str | None, str | None]]] = {
    "users": {"SELECT": ("true", None), "UPDATE": (f"id = {ME}", None)},
    # Anonymous totals (average, histogram) count everybody's, so reading is
    # open here and app/privacy.py decides whose name is shown with one.
    "ratings": {"SELECT": ("true", None), "ALL": (MINE, None)},
    "movie_reactions": {"SELECT": ("true", None), "ALL": (MINE, None)},
    "reviews": {"SELECT": (open_section("reviews"), None), "ALL": (MINE, None)},
    "watchlist": {"SELECT": (open_section("watchlist"), None), "ALL": (MINE, None)},
    "diary": {"SELECT": (open_section("watched"), None), "ALL": (MINE, None)},
    "deleted_items": {"ALL": (MINE, None)},
    "idempotency_keys": {"ALL": (MINE, None)},
    # Reading is open: "connections of connections" needs other people's.
    "connections": {
        "SELECT": ("true", None),
        # Nobody says yes for the other person: a request is mine and
        # pending, and only one that isn't mine can become accepted.
        "INSERT": (None, f"{IN_PAIR} AND requested_by = {ME} AND status = 'pending'"),
        "UPDATE": (IN_PAIR, f"{IN_PAIR} AND (status <> 'accepted' OR requested_by <> {ME})"),
        "DELETE": (IN_PAIR, None),
    },
    "blocks": {"SELECT": (f"{ME} IN (blocker_id, blocked_id)", None), "ALL": (f"blocker_id = {ME}", None)},
    "notifications": {
        # Also what I caused, and what an admin's group caused: withdrawing a
        # request or removing a member takes the notification back.
        "SELECT": (f"{MINE} OR actor_id = {ME} OR {ADMIN}", None),
        "INSERT": (None, f"actor_id = {ME}"),
        "UPDATE": (MINE, None),
        "DELETE": (f"{MINE} OR actor_id = {ME} OR {ADMIN}", None),
    },
    "groups": {
        "SELECT": (
            "visibility = 'public' OR id IN (SELECT app_my_groups()) OR id IN (SELECT app_my_invitations())",
            None,
        ),
        # Joining locks the group's row, so USING is as open as reading.
        "UPDATE": (
            "visibility = 'public' OR id IN (SELECT app_my_groups()) OR id IN (SELECT app_my_invitations())",
            "id IN (SELECT app_my_groups(2))",
        ),
        "DELETE": ("id IN (SELECT app_my_groups(3))", None),
    },
    "group_members": {
        "SELECT": (f"{IN_GROUP} OR {SEES_GROUP}", None),
        "INSERT": (None, f"{MINE} AND role = 'member' AND {SEES_GROUP} AND NOT {BANNED}"),
        # Only the owner changes roles, and handing over is a trusted route.
        "UPDATE": (ADMIN, f"{OWNER} AND role <> 'owner'"),
        "DELETE": (f"{MINE} OR {ADMIN}", None),
    },
    "group_invitations": {
        "SELECT": (f"{ME} IN (invitee_id, inviter_id) OR {IN_GROUP}", None),
        "INSERT": (None, f"inviter_id = {ME} AND {IN_GROUP}"),
        "DELETE": (f"{ME} IN (invitee_id, inviter_id) OR {ADMIN}", None),
    },
    "group_bans": {
        "SELECT": (f"{MINE} OR {IN_GROUP}", None),
        "INSERT": (None, ADMIN),
        # Accepting an admin's invitation also ends your own ban.
        "DELETE": (f"{ADMIN} OR ({MINE} AND group_id IN (SELECT app_my_invitations()))", None),
    },
    "group_movies": {
        "SELECT": (IN_GROUP, None),
        "INSERT": (None, f"{IN_GROUP} AND added_by = {ME}"),
        "UPDATE": (IN_GROUP, None),
        "DELETE": (IN_GROUP, None),
    },
    "group_movie_votes": {
        "SELECT": (VOTE_IN_GROUP, None),
        "INSERT": (None, f"{MINE} AND {VOTE_IN_GROUP}"),
        "UPDATE": (MINE, None),
        "DELETE": (f"{MINE} OR {VOTE_IN_MY_CARE}", None),  # an admin removing a member
    },
    "group_events": {
        # My own too: "Alice left" is written when Alice is no longer in it.
        "SELECT": (f"{IN_GROUP} OR actor_id = {ME}", None),
        # An admin removing Bob writes "Bob left".
        "INSERT": (None, f"actor_id = {ME} OR (kind = 'left' AND {ADMIN})"),
    },
}


def upgrade() -> None:
    op.execute(FUNCTIONS)
    for table, rules in POLICIES.items():
        for command, (using, check) in rules.items():
            sql = f"CREATE POLICY {table}_{command.lower()} ON {table} FOR {command}"
            if using:
                sql += f" USING ({using})"
            if check:
                sql += f" WITH CHECK ({check})"
            op.execute(sql)
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    for table, rules in POLICIES.items():
        op.execute(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY")
        for command in rules:
            op.execute(f"DROP POLICY {table}_{command.lower()} ON {table}")
    # The role stays: it belongs to the whole server, and is harmless.
    for function in (
        "app_opened(text)",
        "app_my_invitations()",
        "app_my_groups(integer)",
        "app_open_to_me(integer, text)",
        "app_user_id()",
    ):
        op.execute(f"DROP FUNCTION {function}")
