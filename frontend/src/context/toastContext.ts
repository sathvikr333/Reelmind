import { createContext, useContext } from 'react';

export type ToastKind = 'success' | 'error' | 'warning' | 'info';

export interface ToastOptions {
  kind: ToastKind;
  text: string;
  /** One button, e.g. Undo. Pressing it closes the message, then runs this. */
  action?: { label: string; run: () => void | Promise<void> };
  /** A message with the same key (or else the same kind and text) is replaced. */
  key?: string;
}

export interface ToastApi {
  /** Returns the message's id. */
  show: (toast: ToastOptions) => number;
  /** Close it, if it is still there. */
  dismiss: (id: number) => void;
}

// Outside a provider (many tests render one component alone) nothing happens.
export const ToastContext = createContext<ToastApi>({ show: () => 0, dismiss: () => {} });

/** Short messages in the corner: "Removed from your watchlist - Undo". For
    what the screen doesn't show by itself; errors of a form stay at its field. */
export function useToast(): ToastApi {
  return useContext(ToastContext);
}
