"""Made-up members for staging (or your own computer), to have something to test.

    python -m scripts.seed_tmdb --pages 10 --target staging   # films first
    python -m scripts.seed_demo --target staging

Prints one password for all of them. Safe to repeat: it replaces them.

It can't touch real people: there is no `--target production`, and it stops
if the database has a single member that isn't one of its own.
"""

import argparse
import random
import secrets
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.models import (
    Connection,
    DiaryEntry,
    Group,
    GroupEvent,
    GroupMember,
    GroupMovie,
    Movie,
    Rating,
    Review,
    User,
    WatchlistItem,
)
from app.security import hash_password
from scripts._target import add_target_arguments, resolve_target, session_factory

DOMAIN = "@demo.example.com"  # reserved: it can never belong to anybody
NAMES = ["Asha", "Ben", "Chitra", "Diego", "Esi", "Farah"]
WORDS = ["Loved the ending.", "Slow start, great second half.", "The music carries it.", "Not for me.", "Again!"]


def seed(db: Session, password: str) -> dict[str, int]:
    real = db.scalar(select(func.count()).select_from(User).where(~User.email.endswith(DOMAIN, autoescape=True)))
    if real:
        raise SystemExit(f"Refusing: this database has {real} members that aren't made up. Is it really staging?")
    films = list(db.scalars(select(Movie.id).order_by(Movie.popularity.desc().nulls_last(), Movie.id).limit(60)))
    if len(films) < 23:
        raise SystemExit("Add films first: python -m scripts.seed_tmdb --pages 5")

    db.execute(delete(Group).where(Group.name.startswith("Demo: ")))
    db.execute(delete(User))
    pick, now = random.Random(7), datetime.now(UTC)  # noqa: S311 (the same data each time, nothing secret)
    hashed = hash_password(password)
    people = [
        User(
            username=f"demo_{name.lower()}",
            email=name.lower() + DOMAIN,
            display_name=name,
            bio="Not a real person.",
            password_hash=hashed,
        )
        for name in NAMES
    ]
    people[-1].profile_visibility = "private"
    db.add_all(people)
    db.flush()
    for person in people:
        seen = pick.sample(films, 15)
        for n, film in enumerate(seen):
            day = (now - timedelta(days=pick.randrange(400))).date()
            db.add(DiaryEntry(user_id=person.id, movie_id=film, watched_on=day))
            db.add(Rating(user_id=person.id, movie_id=film, rating=pick.randint(4, 10)))
            if n < 6:
                written = now - timedelta(hours=pick.randrange(5000))
                db.add(Review(user_id=person.id, movie_id=film, body=pick.choice(WORDS), created_at=written))
        for film in pick.sample([f for f in films if f not in seen], 8):
            db.add(WatchlistItem(user_id=person.id, movie_id=film))
    for low, high in zip(people, people[1:], strict=False):
        db.add(Connection(user_low_id=low.id, user_high_id=high.id, requested_by=low.id, status="accepted"))
    for visibility in ("public", "private"):
        group = Group(name=f"Demo: {visibility} group", visibility=visibility, description="For testing.")
        db.add(group)
        db.flush()
        for n, person in enumerate(people[:4]):
            db.add(GroupMember(group_id=group.id, user_id=person.id, role=("owner", "admin")[n] if n < 2 else "member"))
        for film in pick.sample(films, 5):
            db.add(GroupMovie(group_id=group.id, movie_id=film, added_by=people[0].id))
        db.add(GroupEvent(group_id=group.id, actor_id=people[0].id, kind="created"))
    db.commit()
    return {"members": len(people), "groups": 2, "films to choose from": len(films)}


def main() -> None:
    parser = argparse.ArgumentParser(description="Fill a test database with made-up members.")
    add_target_arguments(parser)
    args = parser.parse_args()
    if args.target == "production":
        raise SystemExit("Refusing: made-up members don't belong in production.")
    target = resolve_target(args.target, args.confirm_host)
    password = secrets.token_urlsafe(12)
    with session_factory(target)() as db:
        print(seed(db, password))
    print(f"Sign in as {NAMES[0].lower()}{DOMAIN} (or another name) with: {password}")


if __name__ == "__main__":
    main()
