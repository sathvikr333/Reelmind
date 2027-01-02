import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, getSessionUserId } from '../api/client';
import { putBack, UndoError } from '../api/undo';
import { addToWatchlist, getWatchlist, removeFromWatchlist } from '../api/watchlist';
import { useUndoToast } from '../hooks/useUndoToast';
import type { Movie } from '../types/movie';
import { latestQueue } from '../utils/latestQueue';
import { useAuth } from './authContext';
import { useToast } from './toastContext';
import { WatchlistContext, type WatchlistStatus, type WatchlistValue } from './watchlistContext';
import { storage } from '../utils/storage';

/*
  Two homes for one list:
  - Guest: the ids live in the browser (localStorage).
  - Signed in: the database (GET/PUT/DELETE /me/watchlist), so the list
    follows you to any device.
  On sign-in, films saved as a guest are moved to a "waiting to be saved"
  list that belongs to THAT account, and each leaves it only once the server
  has it. Whatever fails is retried next time, never into another account.

  Changes are "optimistic": the heart fills immediately and the request runs
  in the background; if it fails, the change is undone and a message says so.
  Undo goes through the same queue, so it can't overtake a later click.
*/
const GUEST_KEY = 'reelmind.watchlist';
const PENDING_KEY = 'reelmind.watchlistPending'; // { userId: [movie ids] }

function readJson(key: string): unknown {
  try {
    return JSON.parse(storage.get(key) ?? 'null');
  } catch {
    return null;
  }
}
const numbers = (value: unknown) => (Array.isArray(value) ? value.filter((x): x is number => typeof x === 'number') : []);
const loadGuest = () => numbers(readJson(GUEST_KEY));
const saveGuest = (ids: number[]) => storage.set(GUEST_KEY, JSON.stringify(ids));
const loadPending = (userId: number) => numbers((readJson(PENDING_KEY) as Record<number, unknown> | null)?.[userId]);

function savePending(userId: number, ids: number[]) {
  const all = { ...(readJson(PENDING_KEY) as Record<number, number[]> | null) };
  if (ids.length) all[userId] = ids;
  else delete all[userId];
  storage.set(PENDING_KEY, JSON.stringify(all));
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
  /** When it was made: films added here are listed newest first. */
  at: number;
  /** Put back by Undo: it stands where the server's list has it, not on top. */
  inPlace?: boolean;
  /** Send this Undo instead of adding the film again. */
  undoId?: string;
}
let clock = 0;

/** One change on its way to the server, and who is waiting for the outcome. */
interface Job {
  change: Change;
  /** With the id that can undo it, or null (nothing to undo, or replaced by a newer click). */
  resolve: (undoId: string | null) => void;
  reject: (error: unknown) => void;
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

/** Back where it was: before the first film that followed it and is still there. */
function backInPlace(list: number[], id: number, before: number[]): number[] {
  if (list.includes(id)) return list;
  const next = before.slice(before.indexOf(id) + 1).find((other) => list.includes(other));
  const place = next === undefined ? list.length : list.indexOf(next);
  return [...list.slice(0, place), id, ...list.slice(place)];
}

function withChange(changes: Map<number, Change>, id: number, change: Change | null) {
  const next = new Map(changes);
  next.delete(id);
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
  const toast = useToast();
  const offerUndo = useUndoToast();
  // Closes the message about a film, once a newer click makes it out of date.
  const closers = useRef(new Map<number, () => void>());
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

  // One queue per account: requests for a film arrive in click order.
  const queue = useMemo(() => {
    if (userId === null) return null;
    const confirmed = new Map<number, Change>(); // what the server last said yes to
    const newest = new Map<number, Job>(); // the latest click per film, until it is answered
    const sender = latestQueue<number, Job>(
      async (movieId, job) => {
        const { change, resolve } = job;
        if (getSessionUserId() !== userId) return resolve(null);
        let undoId: string | null = null;
        if (change.undoId) await putBack(change.undoId);
        else if (change.saved) await addToWatchlist(movieId);
        else undoId = await removeFromWatchlist(movieId);
        confirmed.set(movieId, change);
        if (newest.get(movieId) === job) newest.delete(movieId);
        resolve(undoId);
      },
      (movieId, error) => {
        // The server said no (or is unreachable): undo the optimistic change.
        const job = newest.get(movieId);
        newest.delete(movieId);
        setAccount((prev) => {
          if (prev?.userId !== userId) return prev;
          return { ...prev, changes: withChange(prev.changes, movieId, confirmed.get(movieId) ?? null) };
        });
        job?.reject(error);
      },
    );
    return {
      confirmed,
      waitingFor: (change: Change) => newest.get(change.movie.id)?.change === change,
      send: (change: Change) =>
        new Promise<string | null>((resolve, reject) => {
          newest.get(change.movie.id)?.resolve(null);
          const job = { change, resolve, reject };
          newest.set(change.movie.id, job);
          sender.push(change.movie.id, job);
        }),
    };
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
    const changes = [...(accountRef.current?.changes.values() ?? [])];
    const settled = new Set(changes.filter((change) => !queue?.waitingFor(change)));
    const update = (change: (list: AccountList) => AccountList) => {
      if (!active) return;
      setGuestIds(loadGuest());
      setPending(loadPending(userId).length);
      setAccount((prev) => change(prev?.userId === userId ? prev : emptyList(userId)));
    };
    run.done.then(
      (movies) =>
        update((list) => {
          for (const change of settled) {
            if (queue?.confirmed.get(change.movie.id) === change) queue.confirmed.delete(change.movie.id);
          }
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
    const inList = new Set(mine.movies.map((m) => m.id));
    const staysInPlace = (c: Change) => c.saved && c.inPlace && inList.has(c.movie.id);
    const added = [...mine.changes.values()]
      .filter((c) => c.saved && !staysInPlace(c))
      .sort((a, b) => b.at - a.at)
      .map((c) => c.movie);
    const rest = mine.movies.filter((m) => {
      const change = mine.changes.get(m.id);
      return !change || staysInPlace(change);
    });
    return [...added, ...rest];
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

  /** Show a change at once and send it; for a signed-in user only. */
  const apply = useCallback(
    (change: Change): Promise<string | null> => {
      if (userId === null || !queue) return Promise.resolve(null);
      const movieId = change.movie.id;
      // Your latest choice wins over a film still waiting from the guest list.
      dropPending(userId, movieId);
      setPending(loadPending(userId).length);
      setAccount((prev) => {
        const list = prev?.userId === userId ? prev : emptyList(userId);
        return { ...list, changes: withChange(list.changes, movieId, change) };
      });
      return queue.send(change);
    },
    [userId, queue],
  );

  const remove = useCallback(
    async (movie: Movie): Promise<(() => Promise<void>) | null> => {
      if (!idsRef.current.includes(movie.id)) return null;
      if (userId === null) {
        const before = loadGuest();
        const save = (ids: number[]) => {
          saveGuest(ids);
          setGuestIds(ids);
        };
        save(before.filter((id) => id !== movie.id));
        return async () => save(backInPlace(loadGuest(), movie.id, before));
      }

      if (getSessionUserId() !== userId) return null;
      const list = accountRef.current?.userId === userId ? accountRef.current : null;
      const earlier = list?.changes.get(movie.id); // set if it was added on this page
      const undoId = await apply({ saved: false, movie, at: ++clock });
      if (!undoId || getSessionUserId() !== userId) return null; // or someone else's page by now

      return async () => {
        if (getSessionUserId() !== userId) return;
        if (idsRef.current.includes(movie.id)) return; // saved again since: nothing to put back
        const reload = () => setAttempt((n) => n + 1);
        // A list fetched since the removal doesn't know its old place: ask for it.
        const placeKnown = accountRef.current?.movies === list?.movies;
        const place = earlier ? { at: earlier.at, inPlace: earlier.inPlace } : { at: ++clock, inPlace: true };
        try {
          await apply({ saved: true, movie, undoId, ...place });
        } catch (error) {
          if (error instanceof UndoError && !error.canRetry) reload();
          throw error;
        }
        if (!placeKnown) reload();
      };
    },
    [userId, apply],
  );

  const toggle = useCallback(
    (movie: Movie, saved?: boolean) => {
      const isSaved = idsRef.current.includes(movie.id);
      if (saved === isSaved) return;
      const save = !isSaved;
      const key = `watchlist:${movie.id}`;
      closers.current.get(movie.id)?.();
      closers.current.delete(movie.id);

      const failed = (what: string) => () => {
        if (getSessionUserId() !== userId) return;
        const id = toast.show({ kind: 'error', key, text: `${movie.title} could not be ${what} your watchlist.` });
        closers.current.set(movie.id, () => toast.dismiss(id));
      };
      if (!save) {
        remove(movie).then((undo) => {
          // No message without an Undo: the film is gone from the list, you can see that.
          if (!undo) return;
          const text = `${movie.title} removed from your watchlist.`;
          const done = `${movie.title} is back on your watchlist.`;
          closers.current.set(movie.id, offerUndo({ key, text, undo, done }));
        }, failed('removed from'));
      } else if (userId === null) {
        const next = [movie.id, ...loadGuest().filter((id) => id !== movie.id)];
        saveGuest(next);
        setGuestIds(next);
      } else {
        // No message when it works: the button turns into a tick.
        apply({ saved: true, movie, at: ++clock }).catch(failed('added to'));
      }
    },
    [userId, apply, remove, toast, offerUndo],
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
      remove,
      retry,
    }),
    [ids, movies, status, userId, pending, toggle, remove, retry],
  );

  return <WatchlistContext.Provider value={value}>{children}</WatchlistContext.Provider>;
}
