import { useEffect, useRef, useState } from 'react';

/*
  When an action removes the row holding the focused button, send the focus to
  the list's heading (give it tabIndex={-1}) instead of losing it. It moves in
  an effect, after the row and any dialog inside it are gone.
*/
export function useFocusTarget<T extends HTMLElement = HTMLHeadingElement>() {
  const ref = useRef<T>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (asked) ref.current?.focus();
  }, [asked]);
  return [ref, () => setAsked((n) => n + 1)] as const;
}
