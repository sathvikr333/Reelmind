import { useEffect, useRef, useState } from 'react';
import { getSessionUserId } from '../../api/client';
import { usePreferences } from '../../context/preferencesContext';
import type { Preferences } from '../../types/settings';
import { latestQueue } from '../../utils/latestQueue';
import type { SaveState } from './SaveNote';

type Key = keyof Preferences;
/** A choice waiting to be sent, and who was signed in when it was made. */
interface Choice {
  value: Preferences[Key];
  owner: number | null;
}

/*
  Saves preferences one request at a time, so quick clicks can't arrive at the
  server in the wrong order. `shown` includes choices still waiting to be sent;
  the provider itself undoes a failed one.
*/
export function usePreferenceSaver() {
  const { preferences, update } = usePreferences();
  const [waiting, setWaiting] = useState<Partial<Preferences>>({});
  const [notes, setNotes] = useState<Partial<Record<Key, SaveState>>>({});
  const latestUpdate = useRef(update);
  const wanted = useRef<Partial<Preferences>>({});
  useEffect(() => {
    latestUpdate.current = update;
  }, [update]);

  // Made on the first change, not while rendering (it reads the refs).
  const queue = useRef<ReturnType<typeof latestQueue<Key, Choice>>>(null);

  function settle(key: Key, state: SaveState) {
    setWaiting((w) => ({ ...w, [key]: undefined }));
    setNotes((n) => ({ ...n, [key]: state }));
  }

  const createQueue = () =>
    latestQueue<Key, Choice>(
      async (key, { value, owner }) => {
        if (getSessionUserId() !== owner) return; // never save into another account
        await latestUpdate.current({ [key]: value });
        if (wanted.current[key] === value) settle(key, 'saved');
      },
      (key) => settle(key, 'failed'),
    );

  const shown = { ...preferences };
  for (const [key, value] of Object.entries(waiting)) {
    if (value !== undefined) Object.assign(shown, { [key]: value });
  }

  function choose<K extends Key>(key: K, value: Preferences[K]) {
    Object.assign(wanted.current, { [key]: value });
    setWaiting((w) => ({ ...w, [key]: value }));
    setNotes((n) => ({ ...n, [key]: 'saving' }));
    (queue.current ??= createQueue()).push(key, { value, owner: getSessionUserId() });
  }

  return { shown, notes, choose };
}
