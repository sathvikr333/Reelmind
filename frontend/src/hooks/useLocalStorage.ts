import { useCallback, useState } from 'react';

/*
  Like useState, but the value is also saved in the browser (localStorage), so
  it survives a refresh. Stands in for "saved on the server" until there is one.
*/
export function useLocalStorage<T>(key: string, initial: T): [T, (update: T | ((previous: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });

  const set = useCallback(
    (update: T | ((previous: T) => T)) => {
      setValue((previous) => {
        const next = typeof update === 'function' ? (update as (p: T) => T)(previous) : update;
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {
          /* storage full or blocked: keep working in memory */
        }
        return next;
      });
    },
    [key],
  );

  return [value, set];
}
