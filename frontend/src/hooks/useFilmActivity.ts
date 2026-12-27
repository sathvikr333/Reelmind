import { useRef, useState } from 'react';
import {
  clearRating,
  clearReaction,
  createReview,
  deleteReview,
  getMyFilmState,
  rateMovie,
  reactToMovie,
  updateReview,
} from '../api/reviews';
import { getSessionUserId } from '../api/client';
import { logWatch as postWatch } from '../api/users';
import { useAuth } from '../context/authContext';
import type { CommunityStats, Movie } from '../types/movie';
import type { MyFilmState, Reaction, Review } from '../types/review';
import { latestQueue } from '../utils/latestQueue';
import { useAsync } from './useAsync';

const NOTHING: MyFilmState = { rating: null, reaction: null, review: null, timesWatched: 0, lastWatchedOn: null };

type Choices = Pick<MyFilmState, 'rating' | 'reaction'>;
type Field = keyof Choices;
type Value = number | Reaction | null;

/** What this page changed, on top of what the server sent. Field by field. */
interface Local {
  mine?: Partial<MyFilmState>;
  stats?: CommunityStats;
  error?: string;
}

function sendChoice(movieId: number, field: Field, value: Value): Promise<CommunityStats> {
  if (field === 'rating') return value === null ? clearRating(movieId) : rateMovie(movieId, value as number);
  return value === null ? clearReaction(movieId) : reactToMovie(movieId, value as Reaction);
}

/*
  Everything a signed-in visitor can do on a film page (rate, like/dislike,
  review) plus the film's live community numbers.

  Rating and reactions are OPTIMISTIC: the stars and thumbs change at once
  and the request runs in the background. They are sent one at a time (see
  utils/latestQueue), so the server ends up with your last choice and the
  newest answer carries the newest numbers; a failure undoes only that field.
  Local changes are stored under the film+user they belong to, so a late
  answer for another film can't touch this one.
*/
export function useFilmActivity(movie: Movie) {
  const { user, openAuth } = useAuth();
  const key = `${movie.id}:${user?.id ?? 'guest'}`;
  const loaded = useAsync(
    () => (user ? getMyFilmState(movie.id) : Promise.resolve(NOTHING)),
    [movie.id, user?.id],
  );
  const [all, setAll] = useState<Record<string, Local>>({});
  const queues = useRef(new Map<string, ReturnType<typeof createQueue>>());
  // How often the review changed, to spot answers that predate the change.
  const reviewVersions = useRef(new Map<string, number>());

  const local = all[key] ?? {};
  const server = !user ? NOTHING : loaded.status === 'success' ? loaded.data : null;
  /** null until your own state is known: never guess "nothing". */
  const mine: MyFilmState | null = server && { ...server, ...local.mine };
  const stats = local.stats ?? movie.community;

  const update = (change: (prev: Local) => Local) => setAll((prev) => ({ ...prev, [key]: change(prev[key] ?? {}) }));

  function createQueue(userId: number) {
    const movieId = movie.id;
    const community = movie.community;
    /** The last values the server is known to have. */
    const confirmed: Choices = { rating: null, reaction: null };
    const queue = latestQueue<Field, Value>(
      async (field, value) => {
        if (getSessionUserId() !== userId) return; // signed out meanwhile
        const version = reviewVersions.current.get(key);
        const next = await sendChoice(movieId, field, value);
        Object.assign(confirmed, { [field]: value });
        const stale = version !== reviewVersions.current.get(key);
        update((prev) => ({
          ...prev,
          stats: stale ? { ...next, reviewCount: (prev.stats ?? community).reviewCount } : next,
        }));
      },
      (field) =>
        update((prev) => ({
          ...prev,
          mine: { ...prev.mine, [field]: confirmed[field] },
          error: 'That didn’t save. Check your connection and try again.',
        })),
    );
    return { ...queue, confirmed };
  }

  function choose(field: Field, value: Value) {
    if (!user) {
      openAuth('login');
      return;
    }
    if (!mine) return;
    let queue = queues.current.get(key);
    if (!queue) queues.current.set(key, (queue = createQueue(user.id)));
    // Idle: what is on screen is what the server has.
    if (!queue.busy()) Object.assign(queue.confirmed, { rating: mine.rating, reaction: mine.reaction });
    update((prev) => ({ ...prev, mine: { ...prev.mine, [field]: value }, error: '' }));
    queue.push(field, value);
  }

  function rate(rating: number | null) {
    if (mine && rating === mine.rating) return;
    choose('rating', rating);
  }

  function react(reaction: Reaction) {
    // Pressing the active thumb again takes it back.
    choose('reaction', mine?.reaction === reaction ? null : reaction);
  }

  function setReview(review: Review | null, countChange: number) {
    reviewVersions.current.set(key, (reviewVersions.current.get(key) ?? 0) + 1);
    update((prev) => {
      const numbers = prev.stats ?? movie.community;
      return {
        ...prev,
        mine: { ...prev.mine, review },
        stats: { ...numbers, reviewCount: Math.max(0, numbers.reviewCount + countChange) },
      };
    });
  }

  /** Post or edit your review (not optimistic: the form shows "Posting…"). */
  async function saveReview(body: string, hasSpoilers = false): Promise<Review> {
    const existing = mine?.review ?? null;
    const review = existing ? await updateReview(existing.id, body, hasSpoilers) : await createReview(movie.id, body, hasSpoilers);
    setReview(review, existing ? 0 : 1);
    return review;
  }

  async function removeReview(): Promise<void> {
    const existing = mine?.review;
    if (!existing) return;
    await deleteReview(existing.id);
    setReview(null, -1);
  }

  /** Add a diary entry (a rewatch if you logged it before). */
  async function logWatch(watchedOn: string): Promise<void> {
    const entry = await postWatch(movie.id, watchedOn);
    if (!server) {
      loaded.reload(); // we never knew the old count: ask again
      return;
    }
    update((prev) => {
      const times = prev.mine?.timesWatched ?? server.timesWatched;
      const before = prev.mine?.lastWatchedOn ?? server.lastWatchedOn;
      const last = before && before > entry.watchedOn ? before : entry.watchedOn;
      return { ...prev, mine: { ...prev.mine, timesWatched: times + 1, lastWatchedOn: last } };
    });
  }

  return {
    signedIn: user !== null,
    username: user?.name ?? null,
    /** null while your own state is loading, or if it failed to (mineError). */
    mine,
    mineError: user !== null && loaded.status === 'error',
    retryMine: loaded.reload,
    stats,
    error: local.error ?? '',
    rate,
    react,
    saveReview,
    removeReview,
    logWatch,
    askToSignIn: () => openAuth('login'),
  };
}

export type FilmActivity = ReturnType<typeof useFilmActivity>;
