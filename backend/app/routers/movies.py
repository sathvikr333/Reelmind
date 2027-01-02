"""Movie endpoints: browse with filters, search, one film, the genre list.

Our database is the catalogue the site serves. TMDB fills the gaps: a
search we haven't seen before also asks TMDB and saves what it finds, and a
film stored only as a summary gets its full details the first time someone
opens it. If TMDB is slow or down, users still get what we have.

The lists everybody sees alike (browsing, similar films, genres) come from
app/shared_cache.py for a few minutes; a hit sends no query at all, because a
session only takes a connection at its first one.
"""

import json
from collections.abc import Callable
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import TypeAdapter
from sqlalchemy import Select, case, func, or_, select
from sqlalchemy.orm import Session

from app import catalog_fill, people_info, ratelimit, shared_cache, watch_links, watch_providers
from app.database import get_db
from app.errors import ApiError
from app.models import Genre, Movie, MovieGenre
from app.schemas import CastMemberOut, MovieOut, MoviePage, WatchProvidersOut
from app.tmdb import TMDBClient, get_tmdb
from app.wikidata import WikidataClient, get_wikidata

router = APIRouter(tags=["movies"])

MAX_LIMIT = 100  # never let one request load the whole table
# "Top rated" ignores films with fewer votes than this: a 10.0 from two votes
# would otherwise beat a 8.7 from 30,000. (Bigger sites use a weighted
# rating; a minimum is the simple first version.)
MIN_VOTES_TOP_RATED = 200
# These two lists sort by date alone. Searches and actor pages save many films
# hardly anybody knows, which would otherwise fill them (well-known new films
# score 5 to 1000, those below 3).
MIN_POPULARITY_BY_DATE = 3

# Films carry our rating counts, so they may not get much older than this.
LIST_SECONDS = SIMILAR_SECONDS = 5 * 60
GENRES_SECONDS = 60 * 60
MAX_CACHED_OFFSET = 200  # the first pages are what people look at

PAGE = TypeAdapter(MoviePage)
FILMS = TypeAdapter(list[MovieOut])
NAMES = TypeAdapter(list[str])

Sort = Literal["popular", "top_rated", "newest", "upcoming"]

# Whitelist: the user picks a NAME, we pick the column. User text never goes
# into ORDER BY, so it can't become SQL. nulls_last(): Postgres puts NULLs
# FIRST in a descending sort, which would open "top rated" with unrated films.
SORTS = {
    "popular": Movie.popularity.desc().nulls_last(),
    "top_rated": Movie.vote_average.desc().nulls_last(),
    "newest": Movie.release_date.desc().nulls_last(),
    "upcoming": Movie.release_date.asc(),  # soonest first
}


def shared(key: list, seconds: int, shape: TypeAdapter, query: Callable):
    """query()'s result in the response's shape, from the cache if possible.
    Only for answers that are the same whoever asks."""

    def build():
        # Through the schema first, so what is stored is what would be sent.
        return shape.dump_python(shape.validate_python(query(), from_attributes=True), mode="json")

    return shared_cache.cached("movies", json.dumps(key), seconds, build, shape.validate_python)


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
                # top_cast is an array: this joins it into one string. Our own
                # function (migration c4e2a7d91b60), because an index can use it.
                func.movie_cast_text(Movie.top_cast).ilike(pattern, escape="\\"),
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
        stmt = stmt.where(Movie.release_date <= today, Movie.popularity >= MIN_POPULARITY_BY_DATE)  # released already
    elif sort == "upcoming":
        stmt = stmt.where(Movie.release_date > today, Movie.popularity >= MIN_POPULARITY_BY_DATE)
    return stmt


def for_the_cdn(request: Request, response: Response) -> None:
    """Dependency: this answer is the same for everybody, so the website's CDN
    may keep it for a minute, and for five more while it fetches a new one.
    Visitors then get it from a city near them, without waking the API.
    s-maxage is for shared caches only; browsers (max-age=0) always ask.

    Not for a signed-in visitor, to be on the safe side, and not for a search:
    what people look for has no business in a shared cache."""
    if "authorization" not in request.headers and "q" not in request.query_params:
        response.headers["Cache-Control"] = "public, max-age=0, s-maxage=60, stale-while-revalidate=300"


@router.get("/movies", response_model=MoviePage, dependencies=[Depends(for_the_cdn)])
def list_movies(
    request: Request,
    # Literal: any other value is rejected with a 422 before this code runs.
    sort: Sort = "popular",
    q: str | None = Query(None, min_length=1, max_length=100, description="Text in the title, director or cast"),
    genre: str | None = Query(None, description='A genre name, e.g. "Drama"'),
    year_from: int | None = Query(None, ge=1870, le=2100),
    year_to: int | None = Query(None, ge=1870, le=2100),
    min_rating: float | None = Query(None, ge=0, le=10),
    limit: int = Query(20, ge=1, le=MAX_LIMIT),
    offset: int = Query(0, ge=0, le=100_000),
    db: Session = Depends(get_db),
    tmdb: TMDBClient | None = Depends(get_tmdb),
):
    """A page of films. `?sort=top_rated&limit=20&offset=40` is page 3;
    `?q=dune&genre=Drama&year_from=2020` combines search and filters.
    A search covers every film on TMDB, not only the ones stored so far."""
    q = q.strip() if q else None
    if q and offset == 0:
        catalog_fill.fill_from_search(db, tmdb, q, ratelimit.client_ip(request))

    def query():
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

    if q or offset > MAX_CACHED_OFFSET:
        return query()
    # "newest" and "upcoming" depend on the day. The genre filter ignores case.
    key = ["list", sort, genre and genre.lower(), year_from, year_to, min_rating, limit, offset, str(date.today())]
    return shared(key, LIST_SECONDS, PAGE, query)


@router.get("/movies/{movie_id}", response_model=MovieOut)
def get_movie(
    movie_id: int,
    request: Request,
    db: Session = Depends(get_db),
    tmdb: TMDBClient | None = Depends(get_tmdb),
):
    """One film by OUR id (not TMDB's), in full. 404 if it doesn't exist."""
    movie = db.get(Movie, movie_id)  # looks up by primary key
    if movie is None:
        raise HTTPException(status_code=404, detail="Movie not found")
    return catalog_fill.load_details(
        db, tmdb, movie, ratelimit.client_ip(request), on_details=people_info.remember_cast
    )


@router.get("/movies/{movie_id}/providers", response_model=WatchProvidersOut)
def movie_providers(
    movie_id: int,
    request: Request,
    region: str = Query("IN", pattern="^[A-Za-z]{2}$", description="Two-letter country code"),
    db: Session = Depends(get_db),
    tmdb: TMDBClient | None = Depends(get_tmdb),
    wikidata: WikidataClient | None = Depends(get_wikidata),
):
    """Where to watch this film (stream, rent, buy) in one country, with a
    link to each service where we know one."""
    movie = db.get(Movie, movie_id)
    if movie is None:
        raise HTTPException(status_code=404, detail="Movie not found")
    # Read now: after a commit, touching `movie` would reconnect to reload it.
    title, tmdb_id = movie.title, movie.tmdb_id
    ip = ratelimit.client_ip(request)
    regions = watch_providers.regions_for(db, tmdb, tmdb_id, ip)
    if regions is None:
        # 503, not an empty list: "we couldn't check" differs from "nowhere".
        raise ApiError(
            503,
            "Can't check where to watch right now. Please try again in a minute.",
            "providers_unavailable",
            headers={"Retry-After": "60"},
        )
    answer = watch_providers.for_region(regions, region.upper())
    return watch_links.add_links(db, wikidata, answer, title, tmdb_id, ip)


@router.get("/movies/{movie_id}/cast", response_model=list[CastMemberOut])
def movie_cast(
    movie_id: int,
    request: Request,
    db: Session = Depends(get_db),
    tmdb: TMDBClient | None = Depends(get_tmdb),
):
    """The main actors with photo and character, top-billed first."""
    movie = db.get(Movie, movie_id)
    if movie is None:
        raise HTTPException(status_code=404, detail="Movie not found")
    cast = people_info.cast_of(db, tmdb, movie.tmdb_id, ratelimit.client_ip(request))
    if cast is None:
        # The page then shows the names stored with the film (top_cast).
        raise ApiError(
            503,
            "Can't load the cast right now. Please try again in a minute.",
            "cast_unavailable",
            headers={"Retry-After": "60"},
        )
    return cast


@router.get("/movies/{movie_id}/similar", response_model=list[MovieOut], dependencies=[Depends(for_the_cdn)])
def similar_movies(
    movie_id: int,
    limit: int = Query(8, ge=1, le=20),
    db: Session = Depends(get_db),
):
    """Films sharing the most genres with this one, then the most popular."""

    def query():
        if db.get(Movie, movie_id) is None:
            raise HTTPException(status_code=404, detail="Movie not found")

        # Self-join of the link table: rows of OTHER films whose genre is one of
        # this film's genres. GROUP BY film and COUNT = how many genres they share.
        mine = MovieGenre.__table__.alias("mine")
        theirs = MovieGenre.__table__.alias("theirs")
        in_common = func.count().label("shared")
        overlap = (
            select(theirs.c.movie_id, in_common)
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

    return shared(["similar", movie_id, limit], SIMILAR_SECONDS, FILMS, query)


@router.get("/genres", response_model=list[str], dependencies=[Depends(for_the_cdn)])
def list_genres(db: Session = Depends(get_db)):
    """Every genre name, A to Z (for the filter menu)."""
    return shared(["genres"], GENRES_SECONDS, NAMES, lambda: db.scalars(select(Genre.name).order_by(Genre.name)).all())
