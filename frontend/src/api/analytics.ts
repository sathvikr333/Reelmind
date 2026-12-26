/*
  Statistics for the signed-in user.

  The aggregation (counting, summing, grouping) happens HERE, not in the page.
  Later this becomes one endpoint, `GET /me/analytics`, and the numbers come
  from SQL (COUNT(DISTINCT movie_id), SUM(runtime), GROUP BY month, ...). The
  page only receives a finished summary and draws it.
*/
import { MOCK_DIARY, MOCK_MY_REVIEWS, type MyReview } from '../data/mockActivity';
import { MOCK_MOVIES } from '../data/mockMovies';
import type { Movie } from '../types/movie';

export interface MonthCount {
  label: string; // "Jan"
  month: string; // "2026-01"
  count: number;
}

export interface GenreCount {
  genre: string;
  count: number;
}

export interface RecentWatch {
  movie: Movie;
  watchedOn: string;
  rating: number;
}

export interface ReviewWithMovie extends MyReview {
  movie: Movie;
}

export interface AnalyticsSummary {
  filmsWatched: number; // distinct films (a rewatch doesn't count twice)
  totalWatches: number; // diary entries, rewatches included
  hoursWatched: number;
  averageRating: number;
  reviewsWritten: number;
  year: number;
  monthly: MonthCount[];
  topGenres: GenreCount[];
  recent: RecentWatch[];
  reviews: ReviewWithMovie[];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function getAnalytics(): Promise<AnalyticsSummary> {
  const byId = new Map(MOCK_MOVIES.map((movie) => [movie.id, movie]));
  const year = 2026;

  const watches = MOCK_DIARY.flatMap((entry) => {
    const movie = byId.get(entry.movieId);
    return movie ? [{ ...entry, movie }] : [];
  });

  const monthly: MonthCount[] = MONTHS.map((label, i) => {
    const month = `${year}-${String(i + 1).padStart(2, '0')}`;
    return { label, month, count: watches.filter((w) => w.watchedOn.startsWith(month)).length };
  });

  // Genre counts use every watch, so rewatching a film adds to its genres.
  const genreTotals = new Map<string, number>();
  for (const w of watches) for (const genre of w.movie.genres) genreTotals.set(genre, (genreTotals.get(genre) ?? 0) + 1);
  const topGenres = [...genreTotals]
    .map(([genre, count]) => ({ genre, count }))
    .sort((a, b) => b.count - a.count || a.genre.localeCompare(b.genre))
    .slice(0, 6);

  const minutes = watches.reduce((sum, w) => sum + (w.movie.runtimeMinutes ?? 0), 0);
  const ratingSum = watches.reduce((sum, w) => sum + w.rating, 0);

  const summary: AnalyticsSummary = {
    filmsWatched: new Set(watches.map((w) => w.movieId)).size,
    totalWatches: watches.length,
    hoursWatched: Math.round(minutes / 6) / 10,
    averageRating: watches.length ? Math.round((ratingSum / watches.length) * 10) / 10 : 0,
    reviewsWritten: MOCK_MY_REVIEWS.length,
    year,
    monthly,
    topGenres,
    recent: [...watches]
      .sort((a, b) => b.watchedOn.localeCompare(a.watchedOn))
      .slice(0, 5)
      .map((w) => ({ movie: w.movie, watchedOn: w.watchedOn, rating: w.rating })),
    reviews: MOCK_MY_REVIEWS.flatMap((review) => {
      const movie = byId.get(review.movieId);
      return movie ? [{ ...review, movie }] : [];
    }),
  };

  return new Promise((resolve) => setTimeout(() => resolve(summary), 450));
}
