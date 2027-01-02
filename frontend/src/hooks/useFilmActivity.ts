import { useRef, useState } from 'react';
import { getMovie } from '../api/movies';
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
import { announceActivity, putBack, UndoError } from '../api/undo';
import { logWatch as postWatch } from '../api/users';
import { useAuth } from '../context/authContext';
import { useToast, type ToastOptions } from '../context/toastContext';
import type { CommunityStats, Movie } from '../types/movie';
import type { MyFilmState, Reaction, Review } from '../types/review';
import { latestQueue } from '../utils/latestQueue';
import { useActivityChange } from './useActivityChange';
import { useAsync } from './useAsync';
import { useUndoToast } from './useUndoToast';

const NOTHING: MyFilmState = { rating: null, reaction: null, review: null, timesWatched: 0, lastWatchedOn: null };

type Choices = Pick<MyFilmState, 'rating' | 'reaction'>;
type Field = keyof Choices;
type Value = number | Reaction | null;

/** What this page changed, on top of what the server sent. Field by field. */
interface Local {
  mine?: Partial<MyFilmState>;
  stats?: CommunityStats;
  /** Your reaction as those numbers count it (unset: as first loaded). */
  counted?: Reaction | null;
}

/** The like/dislike numbers as they will be once your choice has arrived. */
function withReaction(stats: CommunityStats, counted: Reaction | null, chosen: Reaction | null): CommunityStats {
  if (counted === chosen) return stats;
  const moved = (side: Reaction) => Number(chosen === side) - Number(counted === side);
  return {
    ...stats,
    likeCount: Math.max(0, stats.likeCount + moved('like')),
    dislikeCount: Math.max(0, stats.dislikeCount + moved('dislike')),
  };
}

function sendChoice(movieId: number, field: Field, value: Value): Promise<CommunityStats> {
  if (field === 'rating') return value === null ? clearRating(movieId) : rateMovie(movieId, value as number);
  return value === null ? clearReaction(movieId) : reactToMovie(movieId, value as Reaction);
}

/*
  Everything a signed-in visitor can do on a film page (rate, like/dislike,
  review) plus the film's live community numbers.

  Rating and reactions are OPTIMISTIC: the stars, thumbs and like counts
  change at once and the request runs in the background. They are sent one at a time (see
  utils/latestQueue), so the server ends up with your last choice and the
  newest answer carries the newest numbers; a failure undoes only that field
  and says so in a message (the thumbs and stars are far apart on the page).
  Local changes are stored under the film+user they belong to, so a late
  answer for another film can't touch this one.
*/
export function useFilmActivity(movie: Movie) {
  const { user, openAuth } = useAuth();
  const toast = useToast();
  const offerUndo = useUndoToast();
  const failure = useRef(0); // the message about a choice that wasn't saved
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
  const known = local.stats ?? movie.community;
  const counted = local.counted === undefined ? (server?.reaction ?? null) : local.counted;
  const stats = mine ? withReaction(known, counted, mine.reaction) : known;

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
          counted: confirmed.reaction,
        }));
      },
      (field) => {
        update((prev) => ({ ...prev, mine: { ...prev.mine, [field]: confirmed[field] } }));
        if (getSessionUserId() !== userId) return;
        const what = field === 'rating' ? 'rating of' : 'reaction to';
        failure.current = toast.show({
          kind: 'error',
          key: `activity:${movieId}`,
          text: `Your ${what} ${movie.title} didn’t save. Check your connection and try again.`,
        });
      },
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
    toast.dismiss(failure.current);
    update((prev) => ({ ...prev, mine: { ...prev.mine, [field]: value } }));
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

  const reviewKey = `review:${movie.id}`;

  /** A message about something you did, unless you signed out while it was sent. */
  function say(message: ToastOptions) {
    if (getSessionUserId() === user?.id) toast.show(message);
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
    // The same key as "Review deleted": its Undo has nothing to put back now.
    say({ kind: 'success', key: reviewKey, text: existing ? 'Review updated.' : 'Review posted.' });
    return review;
  }

  /** Delete it and offer Undo. Resolves to false (and says so) if that failed. */
  async function removeReview(): Promise<boolean> {
    const existing = mine?.review;
    if (!existing) return false;
    const movieId = movie.id;
    let undoId: string | null;
    try {
      undoId = await deleteReview(existing.id);
    } catch {
      say({ kind: 'error', key: reviewKey, text: 'Could not delete your review. Please try again.' });
      return false;
    }
    setReview(null, -1);
    if (getSessionUserId() !== user?.id) return true;
    offerUndo({
      key: reviewKey,
      text: 'Review deleted.',
      done: 'Your review is back.',
      undo: undoId
        ? async () => {
            const announce = (what: 'added' | 'check') =>
              announceActivity({ what, kind: 'review', id: existing.id, movieId });
            try {
              await putBack(undoId);
            } catch (error) {
              // Refused: perhaps there is a newer review, from another tab.
              if (error instanceof UndoError && !error.canRetry) announce('check');
              throw error;
            }
            announce('added');
          }
        : undefined,
    });
    return true;
  }

  // An Undo, here or in a message left over from another page, changed your
  // review or diary: ask the server what is true now. Quietly, because
  // "loading" would close the form and lose what is being typed in it.
  const refreshes = useRef(0);
  useActivityChange(async (change) => {
    if (change.movieId !== movie.id || !user) return;
    const mineOnly = ++refreshes.current;
    const version = reviewVersions.current.get(key);
    try {
      const [now, film] = await Promise.all([getMyFilmState(movie.id), getMovie(movie.id)]);
      if (mineOnly !== refreshes.current) return;
      const { review, timesWatched, lastWatchedOn } = now;
      const diary = { timesWatched, lastWatchedOn };
      // You posted or edited a review while we asked: that is newer.
      if (version !== reviewVersions.current.get(key)) {
        update((prev) => ({ ...prev, mine: { ...prev.mine, ...diary } }));
        return;
      }
      reviewVersions.current.set(key, (version ?? 0) + 1); // a rating's answer on its way is older
      update((prev) => {
        const numbers = prev.stats ?? movie.community;
        const reviewCount = film?.community.reviewCount ?? numbers.reviewCount;
        return { ...prev, mine: { ...prev.mine, review, ...diary }, stats: { ...numbers, reviewCount } };
      });
    } catch {
      // Not known any more, so don't guess: load it in the open, with "Try again".
      update((prev) => {
        const rest = { ...prev.mine };
        delete rest.review;
        delete rest.timesWatched;
        delete rest.lastWatchedOn;
        return { ...prev, mine: rest };
      });
      loaded.reload();
    }
  });

  /** Add a diary entry (a rewatch if you logged it before). */
  async function logWatch(watchedOn: string): Promise<void> {
    const entry = await postWatch(movie.id, watchedOn);
    say({ kind: 'success', key: `diary:${movie.id}`, text: `${movie.title} added to your diary.` });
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
    rate,
    react,
    saveReview,
    removeReview,
    logWatch,
    askToSignIn: () => openAuth('login'),
  };
}

export type FilmActivity = ReturnType<typeof useFilmActivity>;
