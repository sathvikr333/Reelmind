"""A user's statistics, computed in SQL (the database does the counting).

Every query is filtered on ONE user, and the diary/ratings/reviews indexes
all start with user_id, so the cost grows with that user's activity (a few
thousand rows for a heavy user), never with the size of the whole site.
If this ever got slow, the answer would be caching the result per user for
a minute or precomputing it when they log a watch, not a bigger server.

Counting rules (the product decision, see schemas.StatsOut):
- films watched = distinct films; diary entries and watch time count rewatches;
- a film counts once in EACH of its genres;
- ratings are the user's current ratings, all time.
"""

from datetime import date

from sqlalchemy import distinct, exists, extract, func, select, tuple_
from sqlalchemy.orm import Session, aliased

from app.models import DiaryEntry, Genre, Movie, MovieGenre, Rating, Review
from app.schemas import GenreCount, MonthCount, StatsOut, YearCount

TOP_GENRES = 8


def _months(year: int | None, today: date) -> list[str]:
    """The 12 month labels the chart shows: that year's, or the last 12."""
    if year is not None:
        return [f"{year}-{m:02d}" for m in range(1, 13)]
    labels = []
    y, m = today.year, today.month
    for _ in range(12):
        labels.append(f"{y}-{m:02d}")
        y, m = (y, m - 1) if m > 1 else (y - 1, 12)
    return labels[::-1]


def user_stats(db: Session, user_id: int, year: int | None, today: date) -> StatsOut:
    # The user's diary entries in the chosen period, as a subquery the other
    # queries build on.
    entries = select(DiaryEntry).where(DiaryEntry.user_id == user_id)
    if year is not None:
        entries = entries.where(DiaryEntry.watched_on.between(date(year, 1, 1), date(year, 12, 31)))
    e = entries.subquery()

    # An entry is a rewatch if the user logged the same film EARLIER (ever,
    # not only inside this year).
    earlier = aliased(DiaryEntry)
    is_rewatch = exists().where(
        earlier.user_id == user_id,
        earlier.movie_id == e.c.movie_id,
        tuple_(earlier.watched_on, earlier.id) < tuple_(e.c.watched_on, e.c.id),
    )

    totals = db.execute(
        select(
            func.count(),
            func.count(distinct(e.c.movie_id)),
            func.coalesce(func.sum(Movie.runtime_minutes), 0),
            func.count().filter(Movie.runtime_minutes.is_(None)),
            func.count().filter(is_rewatch),
        )
        .select_from(e)
        .join(Movie, Movie.id == e.c.movie_id)
    ).one()
    entry_count, film_count, minutes, untimed, rewatches = totals

    genres = db.execute(
        select(Genre.name, func.count(distinct(e.c.movie_id)).label("films"))
        .select_from(e)
        .join(MovieGenre, MovieGenre.movie_id == e.c.movie_id)
        .join(Genre, Genre.id == MovieGenre.genre_id)
        .group_by(Genre.name)
        .order_by(func.count(distinct(e.c.movie_id)).desc(), Genre.name)
        .limit(TOP_GENRES)
    ).all()

    # Per month: counted over the 12 months shown (a separate range from the
    # `year` filter when showing "the last 12 months").
    labels = _months(year, today)
    first = date.fromisoformat(labels[0] + "-01")
    last_y, last_m = int(labels[-1][:4]), int(labels[-1][5:])
    end = date(last_y + (last_m == 12), last_m % 12 + 1, 1)  # first day after the range
    month = func.to_char(DiaryEntry.watched_on, "YYYY-MM")
    month_rows = dict(
        db.execute(
            select(month, func.count())
            .where(DiaryEntry.user_id == user_id, DiaryEntry.watched_on >= first, DiaryEntry.watched_on < end)
            .group_by(month)
        ).all()
    )

    year_col = extract("year", DiaryEntry.watched_on).label("y")
    years = db.execute(
        select(year_col, func.count(), func.count(distinct(DiaryEntry.movie_id)))
        .where(DiaryEntry.user_id == user_id)
        .group_by(year_col)
        .order_by(year_col.desc())
    ).all()

    distribution = [0] * 10
    for score, n in db.execute(
        select(Rating.rating, func.count()).where(Rating.user_id == user_id).group_by(Rating.rating)
    ).all():
        distribution[score - 1] = n
    ratings_count = sum(distribution)
    average = sum((i + 1) * n for i, n in enumerate(distribution)) / ratings_count if ratings_count else None

    reviews_count = db.scalar(select(func.count()).select_from(Review).where(Review.user_id == user_id))

    return StatsOut(
        year=year,
        films_watched=film_count,
        diary_entries=entry_count,
        rewatches=rewatches,
        watch_minutes=minutes,
        entries_without_runtime=untimed,
        ratings_count=ratings_count,
        average_rating=round(average, 2) if average is not None else None,
        rating_distribution=distribution,
        reviews_count=reviews_count or 0,
        top_genres=[GenreCount(genre=name, films=n) for name, n in genres],
        per_month=[MonthCount(month=label, entries=month_rows.get(label, 0)) for label in labels],
        per_year=[YearCount(year=int(y), entries=n, films=f) for y, n, f in years],
    )
