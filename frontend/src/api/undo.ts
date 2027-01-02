/*
  Taking a deletion back (backend/app/undo.py). Deleting a review, a diary
  entry or a watchlist film answers with an id (api/client.ts, apiDelete);
  sending that id here puts back exactly the same row, with its old dates.
  An id works once and for a few minutes.
*/
import { ApiError, apiRequest } from './client';

/** Why it couldn't be undone, in words for the person at the keyboard. */
export class UndoError extends Error {
  /** Asking again could still work: the server was unreachable, not unwilling. */
  readonly canRetry: boolean;
  /** The server doesn't have the copy any more: too late, or already used. */
  readonly gone: boolean;

  constructor(message: string, { canRetry = false, gone = false } = {}) {
    super(message);
    this.canRetry = canRetry;
    this.gone = gone;
  }
}

export async function putBack(undoId: string): Promise<void> {
  try {
    await apiRequest<void>(`/me/undo/${undoId}`, { method: 'POST' });
  } catch (error) {
    // "Too late" and "there is a newer one": the server's own sentence says why.
    if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
      throw new UndoError(error.message, { gone: error.code === 'undo_gone' });
    }
    throw new UndoError('Couldn’t undo that. Check your connection and try again.', { canRetry: true });
  }
}

// ---------- telling the page ----------

/** A review or diary entry came or went by a button that may be far from the
    page showing it: messages stay on screen while you walk around. */
export interface ActivityChange {
  /** 'check': an Undo was refused, so ask the server what is true. */
  what: 'added' | 'removed' | 'check';
  kind: 'review' | 'diary';
  id: number;
  movieId: number;
}

const listeners = new Set<(change: ActivityChange) => void>();

export function announceActivity(change: ActivityChange): void {
  listeners.forEach((listener) => listener(change));
}

export function onActivity(listener: (change: ActivityChange) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
