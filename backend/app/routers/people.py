"""People in films: an actor's details and filmography (from TMDB).

Ids here are TMDB's person ids. Films are ours: a film we don't have yet is
saved when the page listing it is requested, so every card can link to it.
"""

from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request
from sqlalchemy.orm import Session

from app import catalog, catalog_fill, pagination, people_info, ratelimit
from app.database import get_db
from app.errors import ApiError
from app.schemas import FilmPersonOut, PersonFilmsPage
from app.tmdb import TMDBClient, get_tmdb

router = APIRouter(prefix="/people", tags=["people"])

PersonId = Annotated[int, Path(ge=1, lt=people_info.MAX_ID, description="TMDB's person id")]


def _person_or_error(db: Session, tmdb: TMDBClient | None, person_id: int, ip: str) -> dict:
    known, person = people_info.person(db, tmdb, person_id, ip)
    if not known:
        # Not a 404: "we couldn't check" differs from "doesn't exist".
        raise ApiError(
            503,
            "Can't load this person right now. Please try again in a minute.",
            "person_unavailable",
            headers={"Retry-After": "60"},
        )
    if person is None:
        raise HTTPException(status_code=404, detail="Person not found")
    return person


@router.get("/{person_id}", response_model=FilmPersonOut)
def get_person(
    person_id: PersonId,
    request: Request,
    db: Session = Depends(get_db),
    tmdb: TMDBClient | None = Depends(get_tmdb),
):
    """An actor's photo, biography and facts. Unknown facts are null."""
    person = _person_or_error(db, tmdb, person_id, ratelimit.client_ip(request))
    return {**person, "films_total": len(person["films"])}


@router.get("/{person_id}/films", response_model=PersonFilmsPage)
def get_person_films(
    person_id: PersonId,
    request: Request,
    cursor: str | None = Query(None, max_length=200),
    limit: int = Query(20, ge=1, le=20),
    db: Session = Depends(get_db),
    tmdb: TMDBClient | None = Depends(get_tmdb),
):
    """Every film they acted in, newest first; films without a date come last."""
    after = pagination.decode(cursor, date, int) if cursor else None
    ip = ratelimit.client_ip(request)
    films = _person_or_error(db, tmdb, person_id, ip)["films"]
    if after:
        films = [film for film in films if people_info.sort_key(film) < after]
    page = films[:limit]
    ours = catalog_fill.fill_from_person(db, page, ip)
    items = [
        # summary_row: the same rules as for a stored film (e.g. no votes = no rating).
        {**catalog.summary_row(film), "character": film["character"], "movie": ours.get(film["id"])}
        for film in page
    ]
    more = len(films) > limit
    return {"items": items, "next_cursor": pagination.encode(*people_info.sort_key(page[-1])) if more else None}
