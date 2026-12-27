"""Saving TMDB films into our tables (used by the API and the seed script).

Two shapes of TMDB data arrive:
- a SUMMARY (from lists and search): title, overview, date, images, votes
  and genre ids. Enough for a card in a grid.
- DETAILS (from /movie/{id}): everything, plus runtime, tagline, credits
  and videos. Needed for the film page.

Both are "upserts" keyed on the UNIQUE tmdb_id, so saving a film twice
updates it instead of duplicating it. A summary never overwrites the
detail-only columns, so a fully loaded film stays fully loaded.
"""

from datetime import UTC, date, datetime

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import Genre, Movie, MovieGenre

CAST_SIZE = 8  # top-billed actors kept per film


def parse_date(value: str | None) -> date | None:
    """TMDB sends "2010-07-16", or "" when it doesn't know."""
    try:
        return date.fromisoformat(value) if value else None
    except ValueError:
        return None


def summary_row(d: dict) -> dict:
    """TMDB JSON (summary or details) -> the movies columns both share."""
    release = parse_date(d.get("release_date"))
    votes = d.get("vote_count") or 0
    return {
        "tmdb_id": d["id"],
        "title": d["title"],
        "overview": d.get("overview") or None,
        "release_date": release,
        "release_year": release.year if release else None,
        "poster_path": d.get("poster_path"),
        "backdrop_path": d.get("backdrop_path"),
        "popularity": d.get("popularity"),
        # TMDB's lowest score is 0.5, so 0.0 means "not rated", not a score of
        # zero. NULL sorts it last instead of among the worst films.
        "vote_average": (d.get("vote_average") or None) if votes else None,
        "vote_count": votes,
    }


def details_row(d: dict) -> dict:
    """TMDB details JSON -> every movies column."""
    credits = d.get("credits", {})
    return {
        **summary_row(d),
        # TMDB uses 0 for "unknown"; our CHECK requires > 0, so store NULL.
        "runtime_minutes": d.get("runtime") or None,
        "tagline": d.get("tagline") or None,
        "director": director(credits),
        "top_cast": [p["name"] for p in credits.get("cast", [])[:CAST_SIZE]],
        "trailer_key": trailer_key(d),
        "details_fetched_at": datetime.now(UTC),
    }


def director(credits: dict) -> str | None:
    """The crew member(s) with the job "Director" (some films have two)."""
    names = [p["name"] for p in credits.get("crew", []) if p.get("job") == "Director"]
    return ", ".join(names[:2]) or None


def trailer_key(d: dict) -> str | None:
    """Pick a YouTube trailer, preferring the official one."""
    videos = [
        v for v in d.get("videos", {}).get("results", []) if v.get("site") == "YouTube" and v.get("type") == "Trailer"
    ]
    # sort() is stable and False < True, so official trailers come first.
    videos.sort(key=lambda v: not v.get("official"))
    return videos[0]["key"] if videos else None


def sync_genres(db: Session, tmdb_genres: list[dict]) -> None:
    """Make sure every TMDB genre exists here, with its TMDB id."""
    known = genre_map(db)
    missing = sorted((g["id"], g["name"]) for g in tmdb_genres if g["id"] not in known)
    if not missing:
        return  # the normal case: no write, no locks
    stmt = insert(Genre).values([{"name": name, "tmdb_id": tmdb_id} for tmdb_id, name in missing])
    db.execute(stmt.on_conflict_do_update(index_elements=[Genre.name], set_={"tmdb_id": stmt.excluded.tmdb_id}))


def genre_map(db: Session) -> dict[int, int]:
    """{TMDB genre id: our genres.id}"""
    return {tmdb_id: our_id for our_id, tmdb_id in db.execute(select(Genre.id, Genre.tmdb_id)) if tmdb_id}


def _upsert(db: Session, rows: list[dict]) -> dict[int, int]:
    """Insert or update films; return {tmdb_id: our movies.id}."""
    stmt = insert(Movie).values(rows)
    # Only the columns we were given are updated: a summary leaves runtime,
    # cast, director, trailer and details_fetched_at as they were.
    columns = [k for k in rows[0] if k != "tmdb_id"]
    stmt = stmt.on_conflict_do_update(
        index_elements=[Movie.tmdb_id],
        set_={k: stmt.excluded[k] for k in columns},
    ).returning(Movie.tmdb_id, Movie.id)
    return dict(db.execute(stmt).all())


def save_summaries(db: Session, results: list[dict]) -> dict[int, int]:
    """Save list/search results; return {tmdb_id: our movies.id}.

    Adds genre links but never removes any (a summary only has ids, and the
    film may already have its full, authoritative genre list)."""
    # One statement can't upsert the same row twice, so drop repeats first.
    # Sorted: two searches saving the same films at once then lock the rows in
    # the same order, so they can't deadlock.
    unique = {d["id"]: d for d in sorted(results, key=lambda d: d["id"]) if d.get("title") and not d.get("adult")}
    if not unique:
        return {}
    ids = _upsert(db, [summary_row(d) for d in unique.values()])

    genres = genre_map(db)
    links = [
        {"movie_id": ids[tmdb_id], "genre_id": genres[g]}
        for tmdb_id, d in unique.items()
        for g in d.get("genre_ids", [])
        if g in genres
    ]
    if links:
        db.execute(insert(MovieGenre).values(links).on_conflict_do_nothing())
    return ids


def save_details(db: Session, d: dict) -> int:
    """Save one film in full; return our movies.id."""
    movie_id = _upsert(db, [details_row(d)])[d["id"]]

    # Details carry genre NAMES too, so a genre we don't know yet is added
    # instead of silently dropped.
    if d.get("genres"):
        sync_genres(db, d["genres"])
    # Replace this film's genre links (TMDB may have re-tagged it).
    db.execute(delete(MovieGenre).where(MovieGenre.movie_id == movie_id))
    genres = genre_map(db)
    links = [{"movie_id": movie_id, "genre_id": genres[g["id"]]} for g in d.get("genres", []) if g["id"] in genres]
    if links:
        db.execute(insert(MovieGenre).values(links))
    return movie_id
