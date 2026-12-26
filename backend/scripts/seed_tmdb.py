"""Bulk-load popular movies from TMDB into the ReelMind database.

Run from backend/ (venv active):
    python -m scripts.seed_tmdb            # 50 pages = about 1,000 movies
    python -m scripts.seed_tmdb --pages 5  # a quick test run

Since the API can find ANY film through its TMDB search fallback, this
script is only a head start: it makes the home page rows (popular, top
rated, ...) rich from day one, and refreshes films already stored.

What it does:
1. Genres:  GET /genre/movie/list   -> genres (with TMDB's genre ids)
2. Ids:     GET /movie/popular      -> a list of TMDB movie ids
3. Details: GET /movie/{id}         -> movies + movie_genres, in full
   (credits and videos appended: cast, director, trailer, and runtime,
    which analytics needs for "hours watched")

Safe to re-run: films are matched on the UNIQUE tmdb_id and updated
("upsert"), so running it twice never creates duplicates.
The TMDB and saving logic lives in app/tmdb.py and app/catalog.py, shared
with the API.
"""

import argparse
import logging
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
from sqlalchemy import select

from app import catalog
from app.config import settings
from app.database import SessionLocal
from app.models import Movie
from app.tmdb import TMDBClient

MAX_PAGES = 500  # TMDB refuses popular pages above 500
WORKERS = 8  # detail requests sent at the same time; TMDB allows about 40/second


def popular_ids(tmdb: TMDBClient, pages: int) -> list[int]:
    ids: list[int] = []  # keeps TMDB's popularity order
    seen: set[int] = set()  # "in" on a set is O(1); on a list it scans everything
    for page in range(1, pages + 1):
        for movie in tmdb.popular(page):
            # The list shifts while we page through it, so a film can appear
            # twice; skip adult titles and films without a poster.
            if movie["id"] not in seen and not movie.get("adult") and movie.get("poster_path"):
                seen.add(movie["id"])
                ids.append(movie["id"])
    return ids


def fetch_details(tmdb: TMDBClient, tmdb_id: int) -> dict | None:
    """None means "skip this film". One bad film (removed from TMDB, or a
    network error that outlasted every retry) must not stop the whole run."""
    try:
        return tmdb.details(tmdb_id)
    except httpx.HTTPError as error:
        reason = (str(error).splitlines() or [type(error).__name__])[0]
        print(f"  skipped tmdb_id {tmdb_id}: {reason}")
        return None


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed movies from TMDB.")
    parser.add_argument("--pages", type=int, default=50, help="20 films per page (max 500)")
    pages = min(parser.parse_args().pages, MAX_PAGES)
    # Show the TMDB client's retry warnings while the script runs.
    logging.basicConfig(level=logging.INFO, format="  %(message)s")

    if not settings.tmdb_read_token:
        raise SystemExit("TMDB_READ_TOKEN is missing from backend/.env")

    started = time.perf_counter()
    with TMDBClient(settings.tmdb_read_token) as tmdb, SessionLocal() as db:
        catalog.sync_genres(db, tmdb.genres())
        db.commit()

        ids = popular_ids(tmdb, pages)
        print(f"Popular films found: {len(ids)}.")
        # The popular list changes daily, so films saved by earlier runs may
        # have dropped out of it. Refresh those too, so no row goes stale.
        new = set(ids)
        older = [i for i in db.scalars(select(Movie.tmdb_id)) if i not in new]
        ids += older
        print(f"Plus {len(older)} films already stored. Fetching details...")

        saved = skipped = 0
        # Threads only do the network calls; all database writes stay in this
        # one thread, because a Session must not be shared between threads.
        with ThreadPoolExecutor(max_workers=WORKERS) as pool:
            for details in pool.map(lambda i: fetch_details(tmdb, i), ids):
                if details is None:
                    skipped += 1
                    continue
                catalog.save_details(db, details)
                saved += 1
                if saved % 100 == 0:
                    db.commit()  # keep progress if the run is interrupted
                    print(f"  {saved}/{len(ids)} saved")
        db.commit()

    print(f"Done: {saved} films saved, {skipped} skipped, in {time.perf_counter() - started:.0f}s")


if __name__ == "__main__":
    main()
