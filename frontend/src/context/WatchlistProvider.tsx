import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { addToWatchlist, getWatchlist, removeFromWatchlist } from '../api/watchlist';
import { useAuth } from './authContext';
import { WatchlistContext, type WatchlistValue } from './watchlistContext';

/*
  Two homes for one list:
  - Guest: the ids live in the browser (localStorage), as before.
  - Signed in: the database (GET/PUT/DELETE /me/watchlist), so the list
    follows you to any device.
  On sign-in, films saved as a guest are added to the account once, then
  the local copy is cleared: nothing is lost by logging in.

  Changes are "optimistic": the heart fills immediately and the request runs
  in the background; if it fails, the change is undone.
*/
const STORAGE_KEY = 'reelmind.watchlist';

function loadLocal(): number[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is number => typeof x === 'number') : [];
  } catch {
    return [];
  }
}

interface AccountList {
  userId: number; // whose list this is, so a previous user's list never shows
  ids: number[];
}

export function WatchlistProvider({ children }: { children: ReactNode }) {
  const { user, checking } = useAuth();
  const [localIds, setLocalIds] = useState<number[]>(loadLocal);
  const [account, setAccount] = useState<AccountList | null>(null);

  // Which list is showing is DERIVED from who is signed in, not copied into
  // a third piece of state, so signing out needs no state update at all.
  const userId = user?.id ?? null;
  const ids = useMemo(
    () => (userId === null ? localIds : account?.userId === userId ? account.ids : []),
    [userId, localIds, account],
  );
  const idsRef = useRef(ids);
  useEffect(() => {
    idsRef.current = ids;
  });

  // Guests: keep the browser copy up to date.
  useEffect(() => {
    if (!checking) localStorage.setItem(STORAGE_KEY, JSON.stringify(localIds));
  }, [localIds, checking]);

  // On sign-in: merge the guest list into the account, then load the account's.
  useEffect(() => {
    if (checking || userId === null) return;
    let active = true;
    (async () => {
      const guestIds = loadLocal();
      // allSettled: a guest id for a film that no longer exists (404) must
      // not stop the others from being saved.
      await Promise.allSettled(guestIds.map(addToWatchlist));
      const saved = await getWatchlist();
      if (!active) return;
      setLocalIds([]); // merged: the browser copy is no longer needed
      setAccount({ userId, ids: saved.map((movie) => movie.id) });
    })().catch(() => {
      /* offline: keep showing what we have */
    });
    return () => {
      active = false;
    };
  }, [userId, checking]);

  const toggle = useCallback(
    (movieId: number) => {
      const wasSaved = idsRef.current.includes(movieId);
      const change = (list: number[], save: boolean) =>
        save ? [movieId, ...list.filter((id) => id !== movieId)] : list.filter((id) => id !== movieId);

      if (userId === null) {
        setLocalIds((prev) => change(prev, !wasSaved));
        return;
      }
      setAccount((prev) => ({ userId, ids: change(prev?.userId === userId ? prev.ids : [], !wasSaved) }));
      (wasSaved ? removeFromWatchlist(movieId) : addToWatchlist(movieId)).catch(() => {
        // The server said no (or is unreachable): undo the optimistic change.
        setAccount((prev) => (prev?.userId === userId ? { userId, ids: change(prev.ids, wasSaved) } : prev));
      });
    },
    [userId],
  );

  const value = useMemo<WatchlistValue>(
    () => ({ ids, has: (movieId) => ids.includes(movieId), toggle }),
    [ids, toggle],
  );

  return <WatchlistContext.Provider value={value}>{children}</WatchlistContext.Provider>;
}
