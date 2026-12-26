"""Load popular movies from TMDB into the ReelMind database.

Run from backend/ (venv active):
    python -m scripts.seed_tmdb            # 50 pages = about 1,000 movies
    python -m scripts.seed_tmdb --pages 5  # a quick test run

What it does:
1. Genres:  GET /genre/movie/list         -> genres table
2. Ids:     GET /movie/popular?page=N     -> a list of TMDB movie ids
3. Details: GET /movie/{id} for each id   -> movies + movie_genres
   (the popular list has no runtime; only the details endpoint does,
    and analytics needs runtime for "hours watched")

Safe to re-run: movies are matched on the UNIQUE tmdb_id and updated
("upsert"), so running it twice never creates duplicates.
"""

import argparse
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.config import settings
from app.database import SessionLocal
from app.models import Genre, Movie, MovieGenre

TMDB_API = "https://api.themoviedb.org/3"
MAX_PAGES = 500  # TMDB refuses popular pages above 500
WORKERS = 8  # detail requests sent at the same time; TMDB allows about 40/second
RETRIES = 5  # tries per request before giving up


def make_client() -> httpx.Client:
    if not settings.tmdb_read_token:
        raise SystemExit("TMDB_READ_TOKEN is missing from backend/.env")
    # One Client reuses connections, so we do far fewer TLS handshakes.
    # The token goes in a header, never in the URL (URLs end up in logs).
    return httpx.Client(
        base_url=TMDB_API,
        headers={"Authorization": f"Bearer {settings.tmdb_read_token}"},
        timeout=20,
    )


def retry_after(response: httpx.Response) -> float:
    """Seconds TMDB asks us to wait. Retry-After may also be an HTTP date
    instead of a number; then we just wait the default."""
    try:
        return max(float(response.headers.get("Retry-After", 2)), 0)
    except ValueError:
        return 2


def get_json(client: httpx.Client, path: str, **params) -> dict:
    """GET with retries. Networks fail now and then (we saw TLS resets),
    and TMDB answers 429 "too many requests" if we go too fast.

    Every failure ends as an httpx.HTTPError (TransportError or
    HTTPStatusError), so callers only need to catch that one type."""
    for attempt in range(RETRIES):
        last = attempt == RETRIES - 1
        try:
            response = client.get(path, params=params)
            response.raise_for_status()  # 4xx/5xx -> HTTPStatusError
            return response.json()
        except httpx.HTTPStatusError as error:
            status = error.response.status_code
            # Only 429 and 5xx can succeed on a retry. Others (404 = film
            # removed, 401 = bad token) would fail the same way every time.
            if last or not (status == 429 or status >= 500):
                raise
            wait = retry_after(error.response) if status == 429 else 2**attempt
        except httpx.TransportError:
            if last:
                raise
            wait = 2**attempt  # back off: 1s, 2s, 4s, 8s
        time.sleep(wait)
    raise AssertionError("unreachable: the last attempt returns or raises")


def seed_genres(client: httpx.Client, db: Session) -> dict[str, int]:
    """Insert TMDB's genre names; return {name: our genres.id}."""
    names = [g["name"] for g in get_json(client, "/genre/movie/list")["genres"]]
    # ON CONFLICT DO NOTHING: a genre that already exists is simply skipped.
    db.execute(insert(Genre).values([{"name": n} for n in names]).on_conflict_do_nothing())
    return {name: genre_id for genre_id, name in db.execute(select(Genre.id, Genre.name))}


def popular_ids(client: httpx.Client, pages: int) -> list[int]:
    ids: list[int] = []  # keeps TMDB's popularity order
    seen: set[int] = set()  # "in" on a set is O(1); on a list it scans everything
    for page in range(1, pages + 1):
        for movie in get_json(client, "/movie/popular", page=page)["results"]:
            # The list shifts while we page through it, so a film can appear
            # twice; skip adult titles and films without a poster.
            if movie["id"] not in seen and not movie.get("adult") and movie.get("poster_path"):
                seen.add(movie["id"])
                ids.append(movie["id"])
    return ids


def fetch_details(client: httpx.Client, tmdb_id: int) -> dict | None:
    """None means "skip this film". One bad film (removed from TMDB, or a
    network error that outlasted every retry) must not stop the whole run."""
    try:
        return get_json(client, f"/movie/{tmdb_id}")
    except httpx.HTTPError as error:
        reason = (str(error).splitlines() or [type(error).__name__])[0]
        print(f"  skipped tmdb_id {tmdb_id}: {reason}")
        return None


def to_row(d: dict) -> dict:
    """TMDB JSON -> a dict whose keys are our movies columns."""
    release = d.get("release_date") or ""
    return {
        "tmdb_id": d["id"],
        "title": d["title"],
        "overview": d.get("overview") or None,
        "release_year": int(release[:4]) if release[:4].isdigit() else None,
        # TMDB uses 0 for "unknown"; our CHECK requires > 0, so store NULL.
        "runtime_minutes": d.get("runtime") or None,
        "poster_path": d.get("poster_path"),
        "backdrop_path": d.get("backdrop_path"),
        "popularity": d.get("popularity"),
        "vote_average": d.get("vote_average"),
    }


def save_movie(db: Session, details: dict, genre_ids: dict[str, int]) -> None:
    row = to_row(details)
    # Upsert: insert, or update the existing row with the same tmdb_id.
    stmt = insert(Movie).values(row)
    stmt = stmt.on_conflict_do_update(
        index_elements=[Movie.tmdb_id],
        set_={k: stmt.excluded[k] for k in row if k != "tmdb_id"},
    ).returning(Movie.id)
    movie_id = db.execute(stmt).scalar_one()

    # Replace this film's genre links (TMDB may have re-tagged it).
    db.execute(delete(MovieGenre).where(MovieGenre.movie_id == movie_id))
    links = [
        {"movie_id": movie_id, "genre_id": genre_ids[g["name"]]}
        for g in details.get("genres", [])
        if g["name"] in genre_ids
    ]
    if links:
        db.execute(insert(MovieGenre).values(links))


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed movies from TMDB.")
    parser.add_argument("--pages", type=int, default=50, help="20 films per page (max 500)")
    pages = min(parser.parse_args().pages, MAX_PAGES)

    started = time.perf_counter()
    with make_client() as client, SessionLocal() as db:
        genre_ids = seed_genres(client, db)
        db.commit()
        print(f"Genres: {len(genre_ids)}")

        ids = popular_ids(client, pages)
        print(f"Popular films found: {len(ids)}. Fetching details...")

        saved = skipped = 0
        # Threads only do the network calls; all database writes stay in this
        # one thread, because a Session must not be shared between threads.
        with ThreadPoolExecutor(max_workers=WORKERS) as pool:
            for details in pool.map(lambda i: fetch_details(client, i), ids):
                if details is None:
                    skipped += 1
                    continue
                save_movie(db, details, genre_ids)
                saved += 1
                if saved % 100 == 0:
                    db.commit()  # keep progress if the run is interrupted
                    print(f"  {saved}/{len(ids)} saved")
        db.commit()

    print(f"Done: {saved} films saved, {skipped} skipped, in {time.perf_counter() - started:.0f}s")


if __name__ == "__main__":
    main()
