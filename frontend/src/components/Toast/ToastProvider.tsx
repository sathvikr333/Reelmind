import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getSessionUserId, onAccountChange } from '../../api/client';
import { ToastContext, type ToastApi, type ToastOptions } from '../../context/toastContext';
import { Toaster } from './Toaster';

const MAX_VISIBLE = 3;

export interface ShownToast extends ToastOptions {
  id: number;
  /** Who was signed in when it was shown (null: a guest). */
  owner: number | null;
}

const isSame = (a: ToastOptions, b: ToastOptions) =>
  a.key !== undefined || b.key !== undefined ? a.key === b.key : a.kind === b.kind && a.text === b.text;

/*
  Holds the messages on screen. It sits above AuthProvider so signing in and
  out can use it too, so it hears about account changes from api/client.
  Only the Toaster draws again when a message comes or goes, not the app.
*/
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ShownToast[]>([]);
  // The list as it is NOW, so a fast second click on Undo finds it gone.
  const live = useRef<ShownToast[]>([]);
  const lastId = useRef(0);

  const change = useCallback((next: ShownToast[]) => {
    live.current = next;
    setToasts(next);
  }, []);

  const dismiss = useCallback(
    (id: number) => {
      if (live.current.some((t) => t.id === id)) change(live.current.filter((t) => t.id !== id));
    },
    [change],
  );

  const show = useCallback(
    (options: ToastOptions) => {
      const id = ++lastId.current;
      const others = live.current.filter((t) => !isSame(t, options));
      change([...others, { ...options, id, owner: getSessionUserId() }].slice(-MAX_VISIBLE));
      return id;
    },
    [change],
  );

  const runAction = useCallback(
    async (toast: ShownToast) => {
      if (!live.current.some((t) => t.id === toast.id)) return;
      dismiss(toast.id);
      try {
        await toast.action?.run();
      } catch {
        show({ kind: 'error', text: 'That didn’t work. Please try again.' });
      }
    },
    [dismiss, show],
  );

  // Someone else is signed in now (or nobody): another person's messages go,
  // and so does any button that would act on the previous list.
  useEffect(
    () =>
      onAccountChange(() => {
        const now = getSessionUserId();
        const keep = live.current.filter((t) => t.owner === now || (t.owner === null && !t.action));
        if (keep.length !== live.current.length) change(keep);
      }),
    [change],
  );

  const api = useMemo<ToastApi>(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <Toaster toasts={toasts} onDismiss={dismiss} onAction={runAction} />
    </ToastContext.Provider>
  );
}
