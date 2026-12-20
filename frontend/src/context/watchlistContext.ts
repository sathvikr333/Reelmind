import { createContext, useContext } from 'react';

/*
  Context = shared state that any component can read without passing props
  through every level. The watchlist is needed by the hero, every card,
  the sidebar badge and the Watchlist page, so it lives here.
*/
export interface WatchlistValue {
  ids: number[];
  has: (movieId: number) => boolean;
  toggle: (movieId: number) => void;
}

export const WatchlistContext = createContext<WatchlistValue | null>(null);

export function useWatchlist(): WatchlistValue {
  const value = useContext(WatchlistContext);
  if (!value) {
    throw new Error('useWatchlist must be used inside <WatchlistProvider>');
  }
  return value;
}
