import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from '../Icon';
import type { ShownToast } from './ToastProvider';
import './Toast.css';

const SHORT_MS = 5_000;
/** Time enough to read it, decide, and reach the button. */
const WITH_ACTION_MS = 10_000;

/* An error stays until it is closed: it says that something you believe was
   done was not, and missing that is worse than one click. (A fourth message
   still pushes the oldest out, so errors can't pile up.) */
function timeFor(toast: ShownToast): number | null {
  if (toast.kind === 'error') return null;
  return toast.action || toast.kind === 'warning' ? WITH_ACTION_MS : SHORT_MS;
}

const ICONS: Record<ShownToast['kind'], IconName> = { success: 'check', info: 'film', warning: 'bell', error: 'close' };
const isUrgent = (toast: ShownToast) => toast.kind === 'error' || toast.kind === 'warning';

interface ToasterProps {
  toasts: ShownToast[];
  onDismiss: (id: number) => void;
  onAction: (toast: ShownToast) => void;
}

/*
  Where the messages appear: the bottom right corner; on a phone above the bar
  at the bottom; and at the top while a dialog is open, because a dialog's
  buttons are at its bottom. The dialog makes room (--toast-room, Modal.css).

  The two lists are always in the page, because screen readers only announce
  what changes inside a live region they already know.
*/
export function Toaster({ toasts, onDismiss, onAction }: ToasterProps) {
  const region = useRef<HTMLDivElement>(null);
  const cameFrom = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = region.current;
    if (!el) return;
    const root = document.documentElement.style;
    const observer = new ResizeObserver(() => root.setProperty('--toast-room', `${el.offsetHeight}px`));
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.removeProperty('--toast-room');
    };
  }, []);

  // The messages come last in the page, a long way to Tab: F8 jumps to them.
  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key !== 'F8') return;
      const buttons = region.current?.querySelectorAll('button');
      if (!buttons?.length) return;
      event.preventDefault();
      buttons[0].focus();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  function rememberOrigin(event: FocusEvent) {
    const from = event.relatedTarget as HTMLElement | null;
    if (!region.current?.contains(from)) cameFrom.current = from;
  }

  /** The pressed button is about to go: put the keyboard back where it was. */
  function leave() {
    if (!region.current?.contains(document.activeElement)) return;
    const back = cameFrom.current;
    if (back?.isConnected) back.focus();
    else document.getElementById('main')?.focus({ preventScroll: true });
  }

  const list = (urgent: boolean) => (
    <div className="toasts__list" role={urgent ? 'alert' : 'status'} aria-atomic="false">
      {toasts
        .filter((toast) => isUrgent(toast) === urgent)
        .map((toast) => (
          <Toast
            key={toast.id}
            toast={toast}
            onExpire={() => onDismiss(toast.id)}
            onDismiss={() => {
              leave();
              onDismiss(toast.id);
            }}
            onAction={() => {
              leave();
              onAction(toast);
            }}
          />
        ))}
    </div>
  );

  return createPortal(
    <div ref={region} className="toasts" role="region" aria-label="Messages (F8)" onFocus={rememberOrigin}>
      {list(true)}
      {list(false)}
    </div>,
    document.body,
  );
}

interface ToastProps {
  toast: ShownToast;
  onExpire: () => void;
  onDismiss: () => void;
  onAction: () => void;
}

function Toast({ toast, onExpire, onDismiss, onAction }: ToastProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const hidden = useTabHidden();
  const paused = hovered || focused || hidden;
  const left = useRef(timeFor(toast));
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  });

  useEffect(() => {
    if (paused || left.current === null) return;
    const started = Date.now();
    const timer = setTimeout(() => expire.current(), left.current);
    return () => {
      clearTimeout(timer);
      // At least a second more, so it never vanishes as you move away.
      left.current = Math.max(1_000, (left.current ?? 0) - (Date.now() - started));
    };
  }, [paused]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.stopPropagation(); // a dialog behind it stays open
    onDismiss();
  }

  return (
    <div
      className={`toast toast--${toast.kind}`}
      onPointerEnter={(event) => event.pointerType !== 'touch' && setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setFocused(false)}
      onKeyDown={onKeyDown}
    >
      <Icon name={ICONS[toast.kind]} className="toast__icon" />
      <p className="toast__text">{toast.text}</p>
      {toast.action && (
        <button type="button" className="toast__action" onClick={onAction}>
          {toast.action.label}
        </button>
      )}
      <button type="button" className="toast__close" aria-label="Dismiss message" onClick={onDismiss}>
        <Icon name="close" />
      </button>
    </div>
  );
}

function useTabHidden(): boolean {
  const [hidden, setHidden] = useState(() => document.visibilityState === 'hidden');
  useEffect(() => {
    const update = () => setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return hidden;
}
