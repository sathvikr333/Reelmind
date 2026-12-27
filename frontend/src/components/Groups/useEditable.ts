import { useState, type DependencyList } from 'react';
import { useAsync } from '../../hooks/useAsync';

/*
  A loaded list you can change after an action, without fetching it again (no
  "Loading…" flash, and the keyboard focus stays put). The edit is remembered
  together with the answer it was made on, so a reload replaces it.
*/
export function useEditable<T>(load: () => Promise<T>, deps: DependencyList) {
  const loaded = useAsync(load, deps);
  const [edit, setEdit] = useState<{ base: T; value: T } | null>(null);
  const data = loaded.status !== 'success' ? undefined : edit?.base === loaded.data ? edit.value : loaded.data;

  function update(change: (value: T) => T) {
    if (loaded.status !== 'success') return;
    const base = loaded.data;
    setEdit((previous) => ({ base, value: change(previous?.base === base ? previous.value : base) }));
  }

  return { status: loaded.status, data, update, reload: loaded.reload };
}
