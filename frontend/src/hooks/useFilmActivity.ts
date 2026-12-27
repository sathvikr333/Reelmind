import { useCallback, useState } from 'react';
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
import { logWatch as postWatch } from '../api/users';
import { useAuth } from '../context/authContext';
import type { CommunityStats, Movie } from '../types/movie';
import type { MyFilmState, Reaction, Review } from '../types/review';
import { useAsync } from './useAsync';

const NOTHING: MyFilmState = { rating: null, reaction: null, review: null, timesWatched: 0, lastWatchedOn: null };

interface Local {
  key: string; // which film + user these changes belong to
  mine?: MyFilmState;
  stats?: CommunityStats;
}

/*
  Everything a signed-in visitor can do on a film page (rate, like/dislike,
  review) plus the film's live community numbers.

  Rating and reactions are OPTIMISTIC: the stars and thumbs change at once,
  the request runs in the background, and the server's answer (the film's
  new numbers) replaces our guess; if it fails, the old value comes back.
  Local changes are stored with the film+user they belong to, so moving to
  another film, or signing out, shows that film's real state (derived state,
  no effect needed to reset it).
*/
export function useFilmActivity(movie: Movie) {
  const { user, openAuth } = useAuth();
  const key = `${movie.id}:${user?.id ?? 'guest'}`;
  const loaded = useAsync(
    () => (user ? getMyFilmState(movie.id) : Promise.resolve(NOTHING)),
    [movie.id, user?.id],
  );
  const [local, setLocal] = useState<Local>({ key });
  const [error, setError] = useState('');

  const mineLoaded = loaded.status === 'success' ? loaded.data : loaded.status === 'error' ? NOTHING : null;
  const current = local.key === key ? local : { key };
  const mine = current.mine ?? mineLoaded;
  const stats = current.stats ?? movie.community;

  const patch = useCallback(
    (change: Omit<Local, 'key'>) => setLocal((prev) => ({ ...(prev.key === key ? prev : {}), ...change, key })),
    [key],
  );

  /** Run an optimistic change: show `next` now, keep it if the server agrees. */
  async function optimistic(next: MyFilmState, request: () => Promise<CommunityStats>) {
    if (!user) {
      openAuth('login');
      return;
    }
    const before = mine ?? NOTHING;
    setError('');
    patch({ mine: next });
    try {
      patch({ mine: next, stats: await request() });
    } catch {
      patch({ mine: before });
      setError('That didn’t save. Check your connection and try again.');
    }
  }

  function rate(rating: number | null) {
    const base = mine ?? NOTHING;
    if (rating === base.rating) return;
    void optimistic({ ...base, rating }, () => (rating === null ? clearRating(movie.id) : rateMovie(movie.id, rating)));
  }

  function react(reaction: Reaction) {
    const base = mine ?? NOTHING;
    // Pressing the active thumb again takes it back.
    const next = base.reaction === reaction ? null : reaction;
    void optimistic({ ...base, reaction: next }, () =>
      next === null ? clearReaction(movie.id) : reactToMovie(movie.id, next),
    );
  }

  /** Post or edit your review (not optimistic: the form shows "Posting…"). */
  async function saveReview(body: string): Promise<Review> {
    const base = mine ?? NOTHING;
    const review = base.review ? await updateReview(base.review.id, body) : await createReview(movie.id, body);
    patch({
      mine: { ...base, review },
      stats: base.review ? stats : { ...stats, reviewCount: stats.reviewCount + 1 },
    });
    return review;
  }

  async function removeReview(): Promise<void> {
    const base = mine ?? NOTHING;
    if (!base.review) return;
    await deleteReview(base.review.id);
    patch({ mine: { ...base, review: null }, stats: { ...stats, reviewCount: Math.max(0, stats.reviewCount - 1) } });
  }

  /** Add a diary entry (a rewatch if you logged it before). */
  async function logWatch(watchedOn: string): Promise<void> {
    const base = mine ?? NOTHING;
    const entry = await postWatch(movie.id, watchedOn);
    const last = base.lastWatchedOn && base.lastWatchedOn > entry.watchedOn ? base.lastWatchedOn : entry.watchedOn;
    patch({ mine: { ...base, timesWatched: base.timesWatched + 1, lastWatchedOn: last } });
  }

  return {
    signedIn: user !== null,
    username: user?.name ?? null,
    /** null while your own state is still loading. */
    mine,
    stats,
    error,
    rate,
    react,
    saveReview,
    removeReview,
    logWatch,
    askToSignIn: () => openAuth('login'),
  };
}

export type FilmActivity = ReturnType<typeof useFilmActivity>;
