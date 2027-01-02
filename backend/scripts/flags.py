"""Show or change feature flags (app/flags.py). Servers notice within 30 s.

Run from backend/ (venv active):
    python -m scripts.flags
    python -m scripts.flags groups off
    python -m scripts.flags groups on
    python -m scripts.flags groups on --percent 10 --user alice --user bob
    python -m scripts.flags groups off --target production
"""

import argparse

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.flags import FLAGS
from app.models import FeatureFlag, User
from scripts._target import add_target_arguments, resolve_target, session_factory


def change(db: Session, name: str, enabled: bool, percent: int = 100, usernames: tuple[str, ...] = ()) -> None:
    user_ids = []
    for username in usernames:
        user_id = db.scalar(select(User.id).where(func.lower(User.username) == username.lower()))
        if user_id is None:
            raise SystemExit(f"No member is called {username}.")
        user_ids.append(user_id)
    values = {"enabled": enabled, "percent": percent, "user_ids": user_ids, "updated_at": func.now()}
    db.execute(
        insert(FeatureFlag).values(name=name, **values).on_conflict_do_update(index_elements=["name"], set_=values)
    )
    db.commit()


def show(db: Session) -> list[str]:
    rows = {row.name: row for row in db.scalars(select(FeatureFlag))}
    lines = []
    for name, default in FLAGS.items():
        state = rows.get(name, default)
        who = f"{state.percent}% of members and {len(state.user_ids)} chosen" if state.percent < 100 else "everybody"
        lines.append(f"{name:<12}{'on for ' + who if state.enabled else 'OFF'}")
    return lines


def main() -> None:
    parser = argparse.ArgumentParser(description="Show or change feature flags.")
    parser.add_argument("name", nargs="?", choices=sorted(FLAGS))
    parser.add_argument("state", nargs="?", choices=["on", "off"])
    parser.add_argument("--percent", type=int, default=100, choices=range(101), metavar="0-100")
    parser.add_argument("--user", action="append", default=[], help="a username that gets it whatever the percentage")
    add_target_arguments(parser)
    args = parser.parse_args()
    if args.name and not args.state:
        parser.error("say on or off")

    target = resolve_target(args.target, args.confirm_host, write=bool(args.name))
    with session_factory(target)() as db:
        if args.name:
            change(db, args.name, args.state == "on", args.percent, tuple(args.user))
        print("\n".join(show(db)))


if __name__ == "__main__":
    main()
