import { useCallback, useEffect, useState, type DependencyList } from 'react';

/*
  Runs an async function (like an API call) and tracks its state.
  A component gets back exactly one of three shapes, so it can't forget
  to handle loading or errors:
    { status: 'loading' } | { status: 'success', data } | { status: 'error', error }
*/
export type AsyncState<T> =
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: Error };

interface StoredResult<T> {
  deps: DependencyList;
  state: AsyncState<T>;
}

const LOADING = { status: 'loading' } as const;

function sameDeps(a: DependencyList, b: DependencyList): boolean {
  return a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
}

/** `reload()` runs the call again (the "Try again" button). */
export function useAsync<T>(load: () => Promise<T>, inputs: DependencyList): AsyncState<T> & { reload: () => void } {
  const [result, setResult] = useState<StoredResult<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const deps = [...inputs, attempt];

  useEffect(() => {
    // If the component unmounts (or deps change) before the call finishes,
    // ignore the late answer instead of updating a screen that moved on.
    let cancelled = false;

    load().then(
      (data) => {
        if (!cancelled) setResult({ deps, state: { status: 'success', data } });
      },
      (error: unknown) => {
        if (!cancelled) {
          const err = error instanceof Error ? error : new Error(String(error));
          setResult({ deps, state: { status: 'error', error: err } });
        }
      },
    );

    return () => {
      cancelled = true;
    };
    // `load` is usually an inline function, so callers pass what it depends on
    // as `deps`. A generic hook can't use an array literal here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  // "Loading" is derived, not stored: if the saved result belongs to
  // different inputs (or there is none yet), we are still loading.
  return { ...(result && sameDeps(result.deps, deps) ? result.state : LOADING), reload };
}
