import { useEffect, type RefObject } from 'react';

/*
  Closes a popup when the user clicks outside it, presses Escape or tabs out
  of it. After Escape the focus goes back to its button (the first one in
  `ref`). Used by the filters, the notifications and the account menu.
*/
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;

    function handlePointer(event: PointerEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (ref.current?.contains(document.activeElement)) ref.current.querySelector('button')?.focus();
      onClose();
    }
    function handleFocus(event: FocusEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    }

    document.addEventListener('pointerdown', handlePointer);
    document.addEventListener('keydown', handleKey);
    document.addEventListener('focusin', handleFocus);
    return () => {
      document.removeEventListener('pointerdown', handlePointer);
      document.removeEventListener('keydown', handleKey);
      document.removeEventListener('focusin', handleFocus);
    };
  }, [ref, open, onClose]);
}
