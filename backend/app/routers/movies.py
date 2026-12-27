"""Movie endpoints: browse with filters, search, one film, the genre list.

Our database is the catalogue the site serves. TMDB fills the gaps: a
search we haven't seen before also asks TMDB and saves what it finds, and a
film stored only as a summary gets its full details the first time someone
opens it. If TMDB is slow or down, users still get what we have.
"""

import logging
import time
from datetime import date
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import Select, case, func, or_, select
from sqlalchemy.orm import Session

from app import catalog
from app.database import get_db
from app.models import Genre, Movie, MovieGenre
from app.schemas import MovieOut, MoviePage
from app.tmdb import TMDBClient, get_tmdb

log = logging.getLogger("reelmind.movies")

router = APIRouter(tags=["movies"])

MAX_LIMIT = 100  # never let one request load the whole table
# "Top rated" ignores films with fewer votes than this: a 10.0 from two votes
# would otherwise beat a 8.7 from 30,000. (Bigger sites use a weighted
# rating; a minimum is the simple first version.)
MIN_VOTES_TOP_RATED = 200

Sort = Literal["popular", "top_rated", "newest", "upcoming"]

# Queries already sent to TMDB recently: {normalised query: time sent}.
# Without it, every page view of the same search would call TMDB again.
# Kept in this process's memory, so it resets on restart and isn't shared
# between several API processes: Redis is the real-world version.
SEARCH_CACHE_SECONDS = 24 * 60 * 60
_searched_recently: dict[str, float] = {}


def fill_from_tmdb_search(db: Session, tmdb: TMDBClient | None, q: str) -> None:
    """Ask TMDB about a search we haven't seen lately, and save the films it
    finds, so the database query that follows can return them."""
    key = " ".join(q.lower().split())
    sent = _searched_recently.get(key)
    if tmdb is None or (sent is not None and time.time() - sent < SEARCH_CACHE_SECONDS):
        return
    try:
        results = tmdb.search(q)
    except httpx.HTTPError as error:
        # Degrade gracefully: the user still gets our own matches.
        log.warning("TMDB search for %r failed: %s", q, error)
        return
    catalog.save_summaries(db, results)
    db.commit()
    _searched_recently[key] = time.time()


def load_details_if_missing(db: Session, tmdb: TMDBClient | None, movie: Movie) -> Movie:
    """A film saved from a search has no cast, runtime or trailer yet:
    fetch them once, the first time someone opens it."""
    if movie.details_fetched_at is not None or tmdb is None:
        return movie
    try:
        details = tmdb.details(movie.tmdb_id)
    except httpx.HTTPError as error:
        log.warning("TMDB details for %s failed: %s", movie.tmdb_id, error)
        return movie  # show the summary we have
    catalog.save_details(db, details)
    db.commit()
    db.refresh(movie)  # reload the row (and its genres) as just saved
    return movie


# Whitelist: the user picks a NAME, we pick the column. User text never goes
# into ORDER BY, so it can't become SQL. nulls_last(): Postgres puts NULLs
# FIRST in a descending sort, which would open "top rated" with unrated films.
SORTS = {
    "popular": Movie.popularity.desc().nulls_last(),
    "top_rated": Movie.vote_average.desc().nulls_last(),
    "newest": Movie.release_date.desc().nulls_last(),
    "upcoming": Movie.release_date.asc(),  # soonest first
}


def escape_like(text: str) -> str:
    """In LIKE patterns % and _ are wildcards. Escape them so a search for
    "100%" means the characters "100%", not "100 followed by anything"."""
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def apply_filters(
    stmt: Select,
    *,
    sort: Sort,
    q: str | None,
    genre: str | None,
    year_from: int | None,
    year_to: int | None,
    min_rating: float | None,
) -> Select:
    """Add a WHERE for each filter the client sent. Each is optional, so the
    query is built step by step instead of as one big SQL string."""
    if q:
        # The search box promises "films, directors, actors": match any of them.
        pattern = f"%{escape_like(q)}%"
        stmt = stmt.where(
            or_(
                Movie.title.ilike(pattern, escape="\\"),
                Movie.director.ilike(pattern, escape="\\"),
                # top_cast is an array: join it into one string to search it.
                func.array_to_string(Movie.top_cast, " ").ilike(pattern, escape="\\"),
            )
        )
    if genre:
        # EXISTS instead of JOIN: a join would repeat a film once per matching
        # row; EXISTS only asks "is there at least one link to this genre?".
        stmt = stmt.where(
            select(MovieGenre)
            .join(Genre, Genre.id == MovieGenre.genre_id)
            .where(MovieGenre.movie_id == Movie.id, func.lower(Genre.name) == genre.lower())
            .exists()
        )
    if year_from is not None:
        stmt = stmt.where(Movie.release_year >= year_from)
    if year_to is not None:
        stmt = stmt.where(Movie.release_year <= year_to)
    if min_rating is not None:
        stmt = stmt.where(Movie.vote_average >= min_rating)

    today = date.today()
    if sort == "top_rated":
        stmt = stmt.where(Movie.vote_count >= MIN_VOTES_TOP_RATED)
    elif sort == "newest":
        stmt = stmt.where(Movie.release_date <= today)  # released already
    elif sort == "upcoming":
        stmt = stmt.where(Movie.release_date > today)
    return stmt


@router.get("/movies", response_model=MoviePage)
def list_movies(
    # Literal: any other value is rejected with a 422 before this code runs.
    sort: Sort = "popular",
    q: str | None = Query(None, min_length=1, max_length=100, description="Text in the title, director or cast"),
    genre: str | None = Query(None, description='A genre name, e.g. "Drama"'),
    year_from: int | None = Query(None, ge=1870, le=2100),
    year_to: int | None = Query(None, ge=1870, le=2100),
    min_rating: float | None = Query(None, ge=0, le=10),
    limit: int = Query(20, ge=1, le=MAX_LIMIT),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    tmdb: TMDBClient | None = Depends(get_tmdb),
):
    """A page of films. `?sort=top_rated&limit=20&offset=40` is page 3;
    `?q=dune&genre=Drama&year_from=2020` combines search and filters.
    A search covers every film on TMDB, not only the ones stored so far."""
    q = q.strip() if q else None
    if q and offset == 0:
        fill_from_tmdb_search(db, tmdb, q)
    stmt = apply_filters(
        select(Movie),
        sort=sort,
        q=q,
        genre=genre,
        year_from=year_from,
        year_to=year_to,
        min_rating=min_rating,
    )

    # Count with the SAME filters but without limit/offset: len(rows) would
    # only ever be the size of this page.
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))

    # Movie.id breaks ties (many films share a rating or date), so the order
    # is stable and a film can't show up on two pages.
    order = [SORTS[sort], Movie.id]
    if q:
        # Searching "Up" should show the film called "Up" first, not the most
        # popular film that merely contains "up" somewhere.
        exact = case((func.lower(Movie.title) == q.lower(), 0), else_=1)
        order.insert(0, exact)
    rows = db.scalars(stmt.order_by(*order).limit(limit).offset(offset)).all()

    return {"items": rows, "total": total, "limit": limit, "offset": offset}


@router.get("/movies/{movie_id}", response_model=MovieOut)
def get_movie(
    movie_id: int,
    db: Session = Depends(get_db),
    tmdb: TMDBClient | None = Depends(get_tmdb),
):
    """One film by OUR id (not TMDB's), in full. 404 if it doesn't exist."""
    movie = db.get(Movie, movie_id)  # looks up by primary key
    if movie is None:
        raise HTTPException(status_code=404, detail="Movie not found")
    return load_details_if_missing(db, tmdb, movie)


@router.get("/movies/{movie_id}/similar", response_model=list[MovieOut])
def similar_movies(
    movie_id: int,
    limit: int = Query(8, ge=1, le=20),
    db: Session = Depends(get_db),
):
    """Films sharing the most genres with this one, then the most popular."""
    if db.get(Movie, movie_id) is None:
        raise HTTPException(status_code=404, detail="Movie not found")

    # Self-join of the link table: rows of OTHER films whose genre is one of
    # this film's genres. GROUP BY film and COUNT = how many genres they share.
    mine = MovieGenre.__table__.alias("mine")
    theirs = MovieGenre.__table__.alias("theirs")
    shared = func.count().label("shared")
    overlap = (
        select(theirs.c.movie_id, shared)
        .join(mine, mine.c.genre_id == theirs.c.genre_id)
        .where(mine.c.movie_id == movie_id, theirs.c.movie_id != movie_id)
        .group_by(theirs.c.movie_id)
        .subquery()
    )
    stmt = (
        select(Movie)
        .join(overlap, overlap.c.movie_id == Movie.id)
        .order_by(overlap.c.shared.desc(), Movie.popularity.desc().nulls_last(), Movie.id)
        .limit(limit)
    )
    return db.scalars(stmt).all()


@router.get("/genres", response_model=list[str])
def list_genres(db: Session = Depends(get_db)):
    """Every genre name, A to Z (for the filter menu)."""
    return db.scalars(select(Genre.name).order_by(Genre.name)).all()
