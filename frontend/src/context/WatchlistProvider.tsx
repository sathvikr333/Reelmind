import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { WatchlistContext, type WatchlistValue } from './watchlistContext';

/*
  For now the watchlist is saved in the browser (localStorage), so it survives
  a page reload. On roadmap Day 4 it moves to the backend:
  toggle() will call POST / DELETE /watchlist for the logged-in user.
*/
const STORAGE_KEY = 'reelmind.watchlist';

function loadSaved(): number[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is number => typeof x === 'number') : [];
  } catch {
    return [];
  }
}

export function WatchlistProvider({ children }: { children: ReactNode }) {
  const [ids, setIds] = useState<number[]>(loadSaved);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
  }, [ids]);

  const value = useMemo<WatchlistValue>(
    () => ({
      ids,
      has: (movieId) => ids.includes(movieId),
      toggle: (movieId) =>
        setIds((prev) => (prev.includes(movieId) ? prev.filter((id) => id !== movieId) : [movieId, ...prev])),
    }),
    [ids],
  );

  return <WatchlistContext.Provider value={value}>{children}</WatchlistContext.Provider>;
}
