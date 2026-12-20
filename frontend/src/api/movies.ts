/*
  The ONLY place the UI gets movie data from.

  Today every function reads the mock list and waits a moment, to behave like
  a real network call (so loading states get built and tested). When the
  FastAPI endpoints exist (roadmap Day 3), each body becomes a fetch() to the
  backend, e.g. `GET /movies?sort=popular`, and no component has to change.
*/
import { MOCK_MOVIES } from '../data/mockMovies';
import type { Movie } from '../types/movie';

const FAKE_LATENCY_MS = 400;

function respond<T>(value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), FAKE_LATENCY_MS));
}

function sortedBy(compare: (a: Movie, b: Movie) => number): Movie[] {
  return [...MOCK_MOVIES].sort(compare);
}

export function getTrending(): Promise<Movie[]> {
  // Real version: TMDB "trending this week", stored by our seed script.
  return respond(sortedBy((a, b) => b.popularity - a.popularity).slice(0, 6));
}

export function getPopular(): Promise<Movie[]> {
  return respond(sortedBy((a, b) => b.popularity - a.popularity));
}

export function getTopRated(): Promise<Movie[]> {
  return respond(sortedBy((a, b) => b.tmdbRating - a.tmdbRating));
}

export function getRecentlyReleased(): Promise<Movie[]> {
  return respond(sortedBy((a, b) => b.releaseDate.localeCompare(a.releaseDate)));
}

export function getUpcoming(): Promise<Movie[]> {
  // Mock only: none of these films is unreleased. The real version will use
  // movies whose release date is in the future.
  return respond(sortedBy((a, b) => a.title.localeCompare(b.title)).slice(0, 8));
}

export function getMovie(id: number): Promise<Movie | undefined> {
  return respond(MOCK_MOVIES.find((movie) => movie.id === id));
}

export function getMoviesByIds(ids: number[]): Promise<Movie[]> {
  const byId = new Map(MOCK_MOVIES.map((movie) => [movie.id, movie]));
  return respond(ids.map((id) => byId.get(id)).filter((m): m is Movie => m !== undefined));
}
