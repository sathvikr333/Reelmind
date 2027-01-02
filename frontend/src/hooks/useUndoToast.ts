import { useCallback } from 'react';
import { getSessionUserId } from '../api/client';
import { UndoError } from '../api/undo';
import { useToast, type ToastOptions } from '../context/toastContext';

interface UndoOffer {
  /** One message per thing: a newer one about it replaces the older. */
  key: string;
  /** What happened: "Review deleted." */
  text: string;
  /** Puts it back, or throws an UndoError. Missing: it can't be undone. */
  undo?: () => Promise<void>;
  /** What to say afterwards: "Your review is back." */
  done: string;
}

/*
  Shows "Review deleted. [Undo]" and handles what follows: the thank-you, or
  why it failed, with "Try again" only when that could work. Returns a
  function that closes whichever of those messages is showing.
*/
export function useUndoToast() {
  const toast = useToast();
  return useCallback(
    ({ key, text, undo, done }: UndoOffer): (() => void) => {
      const owner = getSessionUserId();
      let shown = 0;
      let closed = false;
      let unsure = false; // an earlier try got no answer: it may have worked

      const say = (options: Omit<ToastOptions, 'key'>) => {
        // Signed out or switched while we waited: not the next person's news.
        if (!closed && getSessionUserId() === owner) shown = toast.show({ ...options, key });
      };

      async function run(action: () => Promise<void>) {
        try {
          await action();
          say({ kind: 'success', text: done });
        } catch (error) {
          const problem = error instanceof UndoError ? error : new UndoError('Couldn’t undo that.');
          if (problem.gone && unsure) {
            say({ kind: 'info', text: 'The first try may have worked after all. This page shows what is saved now.' });
            return;
          }
          unsure ||= problem.canRetry;
          say({
            kind: 'error',
            text: problem.message,
            action: problem.canRetry ? { label: 'Try again', run: () => run(action) } : undefined,
          });
        }
      }

      say({ kind: 'success', text, action: undo && { label: 'Undo', run: () => run(undo) } });
      return () => {
        closed = true;
        toast.dismiss(shown);
      };
    },
    [toast],
  );
}
