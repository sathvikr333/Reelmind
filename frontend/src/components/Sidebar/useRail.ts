import { useCallback, useEffect, useRef, type FocusEvent, type PointerEvent, type RefObject } from 'react';

const OPEN_DELAY = 90; // ms: just crossing the sidebar must not open it
const CLOSE_DELAY = 220; // ms: a small slip off the edge must not close it

interface RailOptions {
  ref: RefObject<HTMLElement | null>;
  /** False on phones, where the sidebar is a menu opened by a button. */
  enabled: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Stay open whatever the mouse does (the notifications panel is open). */
  held: boolean;
}

/*
  When the narrow sidebar widens: while a mouse is over it, or while it has
  keyboard focus. Escape narrows it again, and it stays narrow until the
  mouse and the focus have left (otherwise it would reopen at once).

  Only "keyboard" focus counts (:focus-visible). Clicking a link focuses it
  too, and would otherwise keep the sidebar open after the mouse has gone.
*/
export function useRail({ ref, enabled, open, setOpen, held }: RailOptions) {
  const timer = useRef(0);
  const hovered = useRef(false);
  const dismissed = useRef(false);

  const later = useCallback(
    (next: boolean, delay: number) => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setOpen(next), delay);
    },
    [setOpen],
  );
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const hasKeyboardFocus = useCallback(() => ref.current?.querySelector(':focus-visible') != null, [ref]);

  // The panel closed while the mouse was elsewhere: nothing else will narrow it.
  const wasHeld = useRef(held);
  useEffect(() => {
    if (enabled && wasHeld.current && !held && !hovered.current && !hasKeyboardFocus()) later(false, CLOSE_DELAY);
    wasHeld.current = held;
  }, [enabled, held, hasKeyboardFocus, later]);

  useEffect(() => {
    if (!enabled || !open) return;
    function onKey(event: KeyboardEvent) {
      // With the notifications or a dialog open, Escape is theirs.
      if (event.key !== 'Escape' || held || (event.target as Element).closest?.('.modal')) return;
      window.clearTimeout(timer.current);
      dismissed.current = true;
      setOpen(false);
    }
    // For touch: a tap anywhere else closes it.
    function onPointerDown(event: globalThis.PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [enabled, open, held, ref, setOpen]);

  if (!enabled) return {};
  return {
    onPointerEnter(event: PointerEvent) {
      if (event.pointerType !== 'mouse') return; // a tap also "enters"
      hovered.current = true;
      if (!dismissed.current) later(true, OPEN_DELAY);
    },
    onPointerLeave(event: PointerEvent) {
      if (event.pointerType !== 'mouse') return;
      hovered.current = false;
      if (!hasKeyboardFocus()) {
        dismissed.current = false;
        if (!held) later(false, CLOSE_DELAY);
      }
    },
    onFocus(event: FocusEvent) {
      if (dismissed.current || !event.target.matches(':focus-visible')) return;
      window.clearTimeout(timer.current);
      setOpen(true);
    },
    onBlur(event: FocusEvent) {
      if (event.currentTarget.contains(event.relatedTarget as Node | null) || hovered.current) return;
      dismissed.current = false;
      if (!held) later(false, 0);
    },
  };
}
