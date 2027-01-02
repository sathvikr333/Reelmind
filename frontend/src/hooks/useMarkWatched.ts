import { useCallback } from 'react';
import { ApiError, getSessionUserId } from '../api/client';
import { announceActivity, UndoError } from '../api/undo';
import { deleteDiaryEntry, logWatch } from '../api/users';
import { useToast } from '../context/toastContext';
import { useWatchlist } from '../context/watchlistContext';
import type { Movie } from '../types/movie';
import type { DiaryEntry } from '../types/user';
import { localToday } from '../utils/format';
import { useUndoToast } from './useUndoToast';

async function removeEntry(entry: DiaryEntry) {
  try {
    await deleteDiaryEntry(entry.id);
  } catch (error) {
    // Deleted already, in another tab: that is what was asked for.
    if (!(error instanceof ApiError && error.status === 404)) throw error;
  }
  announceActivity({ what: 'removed', kind: 'diary', id: entry.id, movieId: entry.film.id });
}

/*
  "I've watched it", from a saved film: a diary entry for today, and the film
  leaves the watchlist. That is two changes on the server, so Undo has two
  halves too. Each is remembered once it is done: "Try again" repeats only
  the other one, and the message says which half is missing.
*/
export function useMarkWatched() {
  const { remove } = useWatchlist();
  const toast = useToast();
  const offerUndo = useUndoToast();

  return useCallback(
    async (movie: Movie): Promise<void> => {
      const { title } = movie;
      const owner = getSessionUserId();
      const signedOut = () => getSessionUserId() !== owner; // while we waited: say nothing
      const key = `watchlist:${movie.id}`;
      let entry: DiaryEntry;
      try {
        entry = await logWatch(movie.id, localToday());
      } catch {
        if (signedOut()) return;
        toast.show({ kind: 'error', key, text: `Couldn’t log ${title} as watched. Please try again.` });
        return;
      }
      announceActivity({ what: 'added', kind: 'diary', id: entry.id, movieId: movie.id });

      if (signedOut()) return; // `remove` still belongs to the person before
      let putOnList: (() => Promise<void>) | null = null;
      let stillListed = false;
      try {
        putOnList = await remove(movie);
      } catch {
        stillListed = true;
      }

      if (signedOut()) return;

      let logged = true;
      const undo = async () => {
        const [diary, list] = await Promise.allSettled([
          logged ? removeEntry(entry) : undefined,
          putOnList ? putOnList() : undefined,
        ]);
        if (diary.status === 'fulfilled') logged = false;
        if (list.status === 'fulfilled') putOnList = null;
        const again = list.status === 'fulfilled' || !(list.reason instanceof UndoError) || list.reason.canRetry;
        if (logged && putOnList) {
          throw new UndoError(`Couldn’t undo that: ${title} is still in your diary and off your watchlist.`, { canRetry: true });
        }
        if (logged) throw new UndoError(`${title} is still in your diary; that part could not be undone.`, { canRetry: true });
        if (putOnList) {
          throw new UndoError(`${title} is out of your diary, but could not be put back on your watchlist.`, { canRetry: again });
        }
      };

      offerUndo({
        key,
        text: stillListed
          ? `${title} logged as watched today, but it could not be taken off your watchlist.`
          : `${title} logged as watched today.`,
        undo,
        done: 'Undone. Your diary and watchlist are as they were.',
      });
    },
    [remove, toast, offerUndo],
  );
}
