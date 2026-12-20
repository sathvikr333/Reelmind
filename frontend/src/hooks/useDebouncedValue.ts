import { useEffect, useState } from 'react';

/*
  Returns `value`, but only after it has stopped changing for `delayMs`.

  Typing "dune" changes the search box four times in a second. Searching on
  every keystroke would mean four requests where one is enough, so the page
  searches with the debounced value instead.
*/
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    // Each new keystroke cancels the previous timer, so only the last one fires.
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
