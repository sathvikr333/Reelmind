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

/*
  Search + filters (used by the home page search panel).

  The filtering happens HERE, not in the page, on purpose. Later the backend
  will do it in SQL (`WHERE title ILIKE ... AND vote_average >= ...`) and this
  function becomes one fetch() with the filters as query parameters. The page
  only ever says "here are my filters, give me the films".
*/
export interface MovieFilters {
  query: string; // matched against title, director and cast
  genre: string; // '' = any
  decade: number | null; // 1990 = films from 1990 to 1999
  minRating: number | null; // 8 = TMDB score of 8.0 or higher
}

export function searchMovies(filters: MovieFilters): Promise<Movie[]> {
  const needle = filters.query.trim().toLowerCase();

  const matches = MOCK_MOVIES.filter((movie) => {
    const year = Number(movie.releaseDate.slice(0, 4));
    const haystack = [movie.title, movie.director, ...movie.cast].join(' ').toLowerCase();

    return (
      (needle === '' || haystack.includes(needle)) &&
      (filters.genre === '' || movie.genres.includes(filters.genre)) &&
      (filters.decade === null || (year >= filters.decade && year < filters.decade + 10)) &&
      (filters.minRating === null || movie.tmdbRating >= filters.minRating)
    );
  });

  return respond(matches.sort((a, b) => b.popularity - a.popularity));
}

export function getGenres(): Promise<string[]> {
  const names = new Set(MOCK_MOVIES.flatMap((movie) => movie.genres));
  return respond([...names].sort());
}

/*
  "More like this": films that share genres with `movieId`, most overlap first,
  then most popular. The backend version is a SQL query over movie_genres:
  GROUP BY movie_id ORDER BY COUNT(*) DESC.
*/
export function getSimilarMovies(movieId: number): Promise<Movie[]> {
  const source = MOCK_MOVIES.find((movie) => movie.id === movieId);
  if (!source) return respond([]);

  const scored = MOCK_MOVIES.filter((movie) => movie.id !== movieId)
    .map((movie) => ({ movie, overlap: movie.genres.filter((g) => source.genres.includes(g)).length }))
    .filter((entry) => entry.overlap > 0)
    .sort((a, b) => b.overlap - a.overlap || b.movie.popularity - a.movie.popularity);

  return respond(scored.slice(0, 8).map((entry) => entry.movie));
}
