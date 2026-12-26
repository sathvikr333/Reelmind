/*
  The signed-in user's watchlist (backend/app/routers/me.py). Guests keep
  theirs in the browser instead; see context/WatchlistProvider.tsx.
*/
import type { Movie } from '../types/movie';
import { apiRequest } from './client';
import { toMovie, type MovieDto } from './movies';

/** Saved films, most recently added first. */
export async function getWatchlist(): Promise<Movie[]> {
  return (await apiRequest<MovieDto[]>('/me/watchlist')).map(toMovie);
}

// PUT/DELETE on the film's own URL are idempotent on the server, so a
// double click or a retry can't create duplicates or errors.
export function addToWatchlist(movieId: number): Promise<void> {
  return apiRequest<void>(`/me/watchlist/${movieId}`, { method: 'PUT' });
}

export function removeFromWatchlist(movieId: number): Promise<void> {
  return apiRequest<void>(`/me/watchlist/${movieId}`, { method: 'DELETE' });
}
