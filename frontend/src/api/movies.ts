/*
  The ONLY place the UI gets movie data from.

  Each function is one call to the FastAPI backend (backend/app/routers/
  movies.py). Components were written against the mock version of this file
  and did not change when it switched to fetch(): that was the point of the
  api/ layer. The backend sends snake_case JSON; toMovie() converts it to the
  camelCase Movie shape the components use.
*/
import type { CommunityStats, Movie } from '../types/movie';
import { ApiError, apiGet } from './client';

/** The JSON of one film, exactly as backend/app/schemas.py MovieOut sends it. */
export interface MovieDto {
  id: number;
  tmdb_id: number;
  title: string;
  overview: string | null;
  release_date: string | null;
  release_year: number | null;
  runtime_minutes: number | null;
  poster_path: string | null;
  backdrop_path: string | null;
  popularity: number | null;
  vote_average: number | null;
  vote_count: number | null;
  tagline: string | null;
  director: string | null;
  top_cast: string[];
  trailer_key: string | null;
  genres: string[];
  rating_avg: number | null;
  rating_count: number;
  review_count: number;
  like_count: number;
  dislike_count: number;
}

/** Community numbers; the rating/reaction endpoints send just these back. */
export type MovieStatsDto = Pick<MovieDto, 'rating_avg' | 'rating_count' | 'review_count' | 'like_count' | 'dislike_count'>;

export function toStats(dto: MovieStatsDto): CommunityStats {
  return {
    ratingAvg: dto.rating_avg,
    ratingCount: dto.rating_count,
    reviewCount: dto.review_count,
    likeCount: dto.like_count,
    dislikeCount: dto.dislike_count,
  };
}

interface MoviePageDto {
  items: MovieDto[];
  total: number;
  limit: number;
  offset: number;
}

/** "First sentence. Second." -> "First sentence." (when there's no tagline) */
function firstSentence(text: string): string {
  const match = text.match(/^.*?[.!?](\s|$)/);
  return (match ? match[0] : text).trim();
}

export function toMovie(dto: MovieDto): Movie {
  const overview = dto.overview ?? '';
  return {
    id: dto.id,
    tmdbId: dto.tmdb_id,
    title: dto.title,
    logline: dto.tagline ?? firstSentence(overview),
    overview,
    releaseDate: dto.release_date,
    runtimeMinutes: dto.runtime_minutes,
    genres: dto.genres,
    director: dto.director,
    cast: dto.top_cast,
    tmdbRating: dto.vote_average,
    popularity: dto.popularity ?? 0,
    posterPath: dto.poster_path,
    backdropPath: dto.backdrop_path,
    trailerKey: dto.trailer_key,
    community: toStats(dto),
  };
}

type Sort = 'popular' | 'top_rated' | 'newest' | 'upcoming';

async function listMovies(params: { sort: Sort; limit: number; offset?: number }): Promise<Movie[]> {
  const page = await apiGet<MoviePageDto>('/movies', params);
  return page.items.map(toMovie);
}

export async function getTrending(): Promise<Movie[]> {
  // The hero features these, and it needs a wide image and a trailer, so keep
  // only films that have both. TMDB "popular" is the closest we store to
  // "trending"; the Popular row starts after these 20 so rows don't repeat.
  const films = await listMovies({ sort: 'popular', limit: 20 });
  return films.filter((m) => m.backdropPath && m.trailerKey).slice(0, 10);
}

export function getPopular(): Promise<Movie[]> {
  return listMovies({ sort: 'popular', limit: 20, offset: 20 });
}

export function getTopRated(): Promise<Movie[]> {
  return listMovies({ sort: 'top_rated', limit: 20 });
}

export function getRecentlyReleased(): Promise<Movie[]> {
  return listMovies({ sort: 'newest', limit: 20 });
}

export function getUpcoming(): Promise<Movie[]> {
  return listMovies({ sort: 'upcoming', limit: 12 });
}

/** undefined = no such film (404); any other failure is thrown. */
export async function getMovie(id: number): Promise<Movie | undefined> {
  if (!Number.isInteger(id) || id < 1) return undefined; // e.g. /movie/abc
  try {
    return toMovie(await apiGet<MovieDto>(`/movies/${id}`));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return undefined;
    throw error;
  }
}

/*
  A guest's watchlist is only ids, so this fetches each saved film (signed-in
  lists come whole from GET /me/watchlist). One failure doesn't lose the rest.
*/
export async function getMoviesByIds(ids: number[]): Promise<{ movies: Movie[]; failed: number }> {
  const results = await Promise.allSettled(ids.map(getMovie));
  return {
    // undefined = the film was removed from the catalogue
    movies: results.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : [])),
    failed: results.filter((r) => r.status === 'rejected').length,
  };
}

/*
  Search + filters (used by the home page search panel). The filtering
  happens in SQL on the server; this only translates the UI's filters into
  query parameters. `total` is every match, `movies` the first page of them.
*/
export interface MovieFilters {
  query: string; // matched against title, director and cast
  genre: string; // '' = any
  decade: number | null; // 1990 = films from 1990 to 1999
  minRating: number | null; // 8 = TMDB score of 8.0 or higher
}

export interface SearchResult {
  movies: Movie[];
  total: number;
}

export const SEARCH_PAGE_SIZE = 60;

export async function searchMovies(filters: MovieFilters): Promise<SearchResult> {
  const page = await apiGet<MoviePageDto>('/movies', {
    q: filters.query.trim(),
    genre: filters.genre,
    year_from: filters.decade,
    year_to: filters.decade === null ? null : filters.decade + 9,
    min_rating: filters.minRating,
    sort: 'popular',
    limit: SEARCH_PAGE_SIZE,
  });
  return { movies: page.items.map(toMovie), total: page.total };
}

export function getGenres(): Promise<string[]> {
  return apiGet<string[]>('/genres');
}

/** "More like this": the server ranks films by shared genres, then popularity. */
export async function getSimilarMovies(movieId: number): Promise<Movie[]> {
  try {
    return (await apiGet<MovieDto[]>(`/movies/${movieId}/similar`)).map(toMovie);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return [];
    throw error;
  }
}
