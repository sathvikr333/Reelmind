"""Give genres to films that have none.

Films saved before the genres table was filled have no movie_genres rows, so
genre filters and "similar films" miss them. This refetches each one from
TMDB and saves it again.

Run from backend/ (venv active):
    python -m scripts.repair_genres --dry-run                      # list them
    python -m scripts.repair_genres                                # local database
    python -m scripts.repair_genres --target production --dry-run
    python -m scripts.repair_genres --target production            # asks for the host name

Safe to re-run: only films that still have no genre are touched. Each film is
committed on its own and no transaction is open while TMDB is being called.
"""

import argparse
import logging
import sys

from sqlalchemy import exists, select

from app import catalog, shared_cache
from app.config import settings
from app.models import Movie, MovieGenre
from app.tmdb import TMDBClient
from scripts._target import add_target_arguments, resolve_target, session_factory, short_error


def films_without_genres(db) -> list[tuple[int, str]]:
    """[(tmdb_id, title), ...]"""
    has_genre = exists(select(MovieGenre.movie_id).where(MovieGenre.movie_id == Movie.id))
    rows = db.execute(select(Movie.tmdb_id, Movie.title).where(~has_genre).order_by(Movie.id))
    return [(tmdb_id, title) for tmdb_id, title in rows]


def repair(sessions, tmdb: TMDBClient | None, url, *, dry_run: bool = False) -> dict[str, int]:
    """Repair every film without genres; return the counts for the summary.

    `sessions()` opens a session; `url` is only used to keep credentials out
    of error messages."""
    summary = {"found": 0, "repaired": 0, "no_genres_on_tmdb": 0, "failed": 0}
    with sessions() as db:
        films = films_without_genres(db)
        db.commit()  # end the read transaction before any network call
        summary["found"] = len(films)
        print(f"Films without genres: {len(films)}")
        if dry_run:
            for tmdb_id, title in films:
                print(f"  {title} (tmdb_id {tmdb_id})")
            return summary
        if not films:
            return summary

        genres = tmdb.genres()
        catalog.sync_genres(db, genres)
        db.commit()

        for tmdb_id, title in films:
            try:
                details = tmdb.details(tmdb_id)  # no transaction open here
                catalog.save_details(db, details)
                db.commit()
            except Exception as error:  # one bad film must not stop the rest
                db.rollback()
                summary["failed"] += 1
                print(f"  failed: {title} (tmdb_id {tmdb_id}): {short_error(error, url)}")
                continue
            if details.get("genres"):
                summary["repaired"] += 1
            else:
                summary["no_genres_on_tmdb"] += 1
                print(f"  TMDB lists no genres: {title} (tmdb_id {tmdb_id})")
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Give genres to films that have none.")
    parser.add_argument("--dry-run", action="store_true", help="only count and list the films; change nothing")
    add_target_arguments(parser)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="  %(message)s")
    # A Windows console may not be able to show every character in a title.
    sys.stdout.reconfigure(errors="replace")

    if not args.dry_run and not settings.tmdb_read_token:
        raise SystemExit("TMDB_READ_TOKEN is missing from backend/.env")
    target = resolve_target(args.target, args.confirm_host, write=not args.dry_run)
    sessions = session_factory(target)

    if args.dry_run:
        repair(sessions, None, target.url, dry_run=True)
        return
    with TMDBClient(settings.tmdb_read_token) as tmdb:
        summary = repair(sessions, tmdb, target.url)
    shared_cache.invalidate_movies()  # reaches the API only through Redis; else its lists refresh in 5 minutes
    print(
        f"Done: {summary['repaired']} repaired, {summary['no_genres_on_tmdb']} without genres on TMDB, "
        f"{summary['failed']} failed (of {summary['found']})."
    )
    if summary["failed"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
