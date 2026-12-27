import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, getSessionUserId } from '../api/client';
import { addToWatchlist, getWatchlist, removeFromWatchlist } from '../api/watchlist';
import type { Movie } from '../types/movie';
import { latestQueue } from '../utils/latestQueue';
import { useAuth } from './authContext';
import { WatchlistContext, type WatchlistStatus, type WatchlistValue } from './watchlistContext';

/*
  Two homes for one list:
  - Guest: the ids live in the browser (localStorage).
  - Signed in: the database (GET/PUT/DELETE /me/watchlist), so the list
    follows you to any device.
  On sign-in, films saved as a guest are moved to a "waiting to be saved"
  list that belongs to THAT account, and each leaves it only once the server
  has it. Whatever fails is retried next time, never into another account.

  Changes are "optimistic": the heart fills immediately and the request runs
  in the background; if it fails, the change is undone.
*/
const GUEST_KEY = 'reelmind.watchlist';
const PENDING_KEY = 'reelmind.watchlistPending'; // { userId: [movie ids] }

function readJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}
const numbers = (value: unknown) => (Array.isArray(value) ? value.filter((x): x is number => typeof x === 'number') : []);
const loadGuest = () => numbers(readJson(GUEST_KEY));
const saveGuest = (ids: number[]) => localStorage.setItem(GUEST_KEY, JSON.stringify(ids));
const loadPending = (userId: number) => numbers((readJson(PENDING_KEY) as Record<number, unknown> | null)?.[userId]);

function savePending(userId: number, ids: number[]) {
  const all = { ...(readJson(PENDING_KEY) as Record<number, number[]> | null) };
  if (ids.length) all[userId] = ids;
  else delete all[userId];
  localStorage.setItem(PENDING_KEY, JSON.stringify(all));
}
const dropPending = (userId: number, movieId: number) =>
  savePending(userId, loadPending(userId).filter((id) => id !== movieId));

/** Save this account's waiting films, stopping if the account changes. */
async function pushPending(userId: number) {
  const claimed = [...new Set([...loadPending(userId), ...loadGuest()])];
  savePending(userId, claimed);
  saveGuest([]);
  // Oldest first, so the server's "most recently added" order matches ours.
  for (const movieId of [...claimed].reverse()) {
    if (getSessionUserId() !== userId) return;
    try {
      await addToWatchlist(movieId);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) continue; // keep it for later
    }
    dropPending(userId, movieId);
  }
}

/** A change made in this tab, shown on top of what the server last sent. */
interface Change {
  saved: boolean;
  movie: Movie;
}

interface AccountList {
  userId: number; // whose list this is, so a previous user's list never shows
  attempt: number;
  status: WatchlistStatus;
  movies: Movie[];
  changes: Map<number, Change>;
}

const emptyList = (userId: number): AccountList => ({
  userId,
  attempt: 0,
  status: 'loading',
  movies: [],
  changes: new Map(),
});

function withChange(changes: Map<number, Change>, id: number, change: Change | null) {
  const next = new Map(changes);
  next.delete(id); // re-inserting keeps the newest change last
  if (change) next.set(id, change);
  return next;
}

export function WatchlistProvider({ children }: { children: ReactNode }) {
  const { user, checking, reconnecting, retrySession } = useAuth();
  const userId = user?.id ?? null;
  const [guestIds, setGuestIds] = useState<number[]>(loadGuest);
  const [account, setAccount] = useState<AccountList | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(0);
  // Which sync is running, so an effect that runs twice doesn't send twice.
  const syncing = useRef<{ key: string; done: Promise<Movie[]> } | null>(null);

  // Another tab may change the guest list.
  useEffect(() => {
    const reload = () => setGuestIds(loadGuest());
    window.addEventListener('storage', reload);
    return () => window.removeEventListener('storage', reload);
  }, []);

  // What the sync below may replace once the server's fresh list arrives.
  const accountRef = useRef(account);
  useEffect(() => {
    accountRef.current = account;
  });

  // One queue per account: PUT and DELETE for a film arrive in click order.
  const queue = useMemo(() => {
    if (userId === null) return null;
    const confirmed = new Map<number, boolean>(); // what the server has said yes to
    const sent = new Map<number, Change>();
    return latestQueue<number, Change>(
      async (movieId, change) => {
        if (getSessionUserId() !== userId) return;
        sent.set(movieId, change);
        await (change.saved ? addToWatchlist(movieId) : removeFromWatchlist(movieId));
        confirmed.set(movieId, change.saved);
      },
      (movieId) => {
        // The server said no (or is unreachable): undo the optimistic change.
        const saved = confirmed.get(movieId);
        const movie = sent.get(movieId)?.movie;
        setAccount((prev) => {
          if (prev?.userId !== userId) return prev;
          const back = saved === undefined || !movie ? null : { saved, movie };
          return { ...prev, changes: withChange(prev.changes, movieId, back) };
        });
      },
    );
  }, [userId]);

  // On sign-in (and on retry): send what is waiting, then load the account's list.
  useEffect(() => {
    if (checking || userId === null) return;
    let active = true;
    const key = `${userId}:${attempt}`;
    let run = syncing.current;
    if (run?.key !== key) {
      const started = { key, done: pushPending(userId).then(getWatchlist) };
      const forget = () => {
        if (syncing.current === started) syncing.current = null;
      };
      started.done.then(forget, forget);
      run = syncing.current = started;
    }
    // Changes already on the server before we asked are part of its answer.
    const settled = new Set(queue?.busy() ? [] : accountRef.current?.changes.values());
    const update = (change: (list: AccountList) => AccountList) => {
      if (!active) return;
      setGuestIds(loadGuest());
      setPending(loadPending(userId).length);
      setAccount((prev) => change(prev?.userId === userId ? prev : emptyList(userId)));
    };
    run.done.then(
      (movies) =>
        update((list) => {
          const changes = new Map([...list.changes].filter(([, change]) => !settled.has(change)));
          return { ...list, attempt, status: 'ready', movies, changes };
        }),
      () => update((list) => ({ ...list, attempt, status: 'error' })),
    );
    return () => {
      active = false;
    };
  }, [userId, checking, attempt, queue]);

  // The list on screen is DERIVED from who is signed in, not copied into a
  // third piece of state, so signing out needs no state update at all.
  const mine = userId !== null && account?.userId === userId ? account : null;

  const movies = useMemo(() => {
    if (userId === null) return null;
    if (!mine) return [];
    const added = [...mine.changes.values()].filter((c) => c.saved).map((c) => c.movie);
    return [...added.reverse(), ...mine.movies.filter((m) => !mine.changes.has(m.id))];
  }, [userId, mine]);

  const ids = useMemo(() => movies?.map((m) => m.id) ?? guestIds, [movies, guestIds]);

  let status: WatchlistStatus = 'ready';
  if (checking) status = 'loading';
  else if (userId === null) status = reconnecting && guestIds.length === 0 ? 'error' : 'ready';
  else if (!mine || (mine.status === 'error' && mine.attempt !== attempt)) status = 'loading';
  else status = mine.status;

  const idsRef = useRef(ids);
  useEffect(() => {
    idsRef.current = ids;
  });

  const toggle = useCallback(
    (movie: Movie, saved?: boolean) => {
      const isSaved = idsRef.current.includes(movie.id);
      if (saved === isSaved) return;
      const save = !isSaved;
      if (userId === null || !queue) {
        const rest = loadGuest().filter((id) => id !== movie.id);
        const next = save ? [movie.id, ...rest] : rest;
        saveGuest(next);
        setGuestIds(next);
        return;
      }
      // Your latest choice wins over a film still waiting from the guest list.
      dropPending(userId, movie.id);
      setPending(loadPending(userId).length);
      const change = { saved: save, movie };
      setAccount((prev) => {
        const list = prev?.userId === userId ? prev : emptyList(userId);
        return { ...list, changes: withChange(list.changes, movie.id, change) };
      });
      queue.push(movie.id, change);
    },
    [userId, queue],
  );

  const retry = useCallback(() => {
    if (userId === null) retrySession();
    else setAttempt((n) => n + 1);
  }, [userId, retrySession]);

  const value = useMemo<WatchlistValue>(
    () => ({
      ids,
      movies,
      status,
      pending: userId === null ? 0 : pending,
      has: (movieId) => ids.includes(movieId),
      toggle,
      retry,
    }),
    [ids, movies, status, userId, pending, toggle, retry],
  );

  return <WatchlistContext.Provider value={value}>{children}</WatchlistContext.Provider>;
}
