import { useSyncExternalStore } from 'react';

/*
  Subscribes to a CSS media query, e.g. useMediaQuery('(max-width: 820px)').
  useSyncExternalStore is React's tool for reading a value that lives outside
  React (here: the browser's viewport) and staying in sync when it changes.
*/
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', notify);
      return () => list.removeEventListener('change', notify);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
