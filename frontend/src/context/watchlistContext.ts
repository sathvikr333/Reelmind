import { createContext, useContext } from 'react';
import type { Movie } from '../types/movie';

/*
  Context = shared state that any component can read without passing props
  through every level. The watchlist is needed by the hero, every card,
  the sidebar badge and the Watchlist page, so it lives here.
*/
export type WatchlistStatus = 'loading' | 'ready' | 'error';

export interface WatchlistValue {
  ids: number[];
  /** The saved films when signed in; null for a guest (only ids are stored). */
  movies: Movie[] | null;
  /** 'error' means the list is unknown, which is not the same as empty. */
  status: WatchlistStatus;
  /** Films from the guest list that the account doesn't have yet. */
  pending: number;
  has: (movieId: number) => boolean;
  /** Flip it; with `saved`, make it so (nothing happens if it already is). */
  toggle: (movie: Movie, saved?: boolean) => void;
  /** Take it off without a message, for a caller that shows its own. Resolves
      once that is saved, with a function that puts the film back in its old
      place (null if there is nothing to put back). Rejects if it failed. */
  remove: (movie: Movie) => Promise<(() => Promise<void>) | null>;
  retry: () => void;
}

export const WatchlistContext = createContext<WatchlistValue | null>(null);

export function useWatchlist(): WatchlistValue {
  const value = useContext(WatchlistContext);
  if (!value) {
    throw new Error('useWatchlist must be used inside <WatchlistProvider>');
  }
  return value;
}
