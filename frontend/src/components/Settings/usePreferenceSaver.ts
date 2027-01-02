import { useRef, useState } from 'react';
import { usePreferences } from '../../context/preferencesContext';
import { useToast } from '../../context/toastContext';
import type { Preferences } from '../../types/settings';
import type { SaveState } from './SaveNote';

type Key = keyof Preferences;

/*
  Changing a preference with a note about how saving went. The provider applies
  it at once, saves in the right order and undoes a failed one.
*/
export function usePreferenceSaver() {
  const { preferences, update } = usePreferences();
  const toast = useToast();
  const failures = useRef(new Map<Key, number>()); // messages about a failed save
  const latest = useRef(new Map<Key, unknown>());
  const [notes, setNotes] = useState<Partial<Record<Key, SaveState>>>({});

  function choose<K extends Key>(key: K, value: Preferences[K]) {
    const note = (state: SaveState) => {
      if (latest.current.get(key) === value) setNotes((n) => ({ ...n, [key]: state }));
    };
    toast.dismiss(failures.current.get(key) ?? 0);
    latest.current.set(key, value);
    note('saving');
    update({ [key]: value }).then(
      () => note('saved'),
      () => {
        note(undefined);
        // A message, not a note: you may have opened another section by now.
        const text = 'Couldn’t save that setting, so it has been put back. Please try again.';
        failures.current.set(key, toast.show({ kind: 'error', key: `preference:${key}`, text }));
      },
    );
  }

  return { shown: preferences, notes, choose };
}
