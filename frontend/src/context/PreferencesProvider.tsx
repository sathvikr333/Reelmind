import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { MotionConfig } from 'motion/react';
import { getSettings, savePreferences } from '../api/settings';
import { useAsync } from '../hooks/useAsync';
import { useLocalStorage } from '../hooks/useLocalStorage';
import type { Preferences } from '../types/settings';
import { useAuth } from './authContext';
import { DEFAULT_PREFERENCES, PreferencesContext, type PreferencesValue } from './preferencesContext';

const STORAGE_KEY = 'reelmind.preferences';

/** What this browser saved as a guest (or before preferences moved to the
    server) that the account still has at its default: copied over once. */
async function loadForAccount(): Promise<Preferences> {
  const { preferences } = await getSettings();
  let local: Partial<Preferences> = {};
  try {
    local = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Preferences>;
  } catch {
    /* unreadable: nothing to copy */
  }
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const changes = Object.fromEntries(
    Object.entries(DEFAULT_PREFERENCES).flatMap(([key, standard]) => {
      const k = key as keyof Preferences;
      const wanted = local[k] !== undefined && !same(local[k], standard) && same(preferences[k], standard);
      return wanted ? [[k, local[k]]] : [];
    }),
  );
  if (Object.keys(changes).length === 0) {
    localStorage.removeItem(STORAGE_KEY);
    return preferences;
  }
  try {
    const merged = await savePreferences(changes);
    localStorage.removeItem(STORAGE_KEY);
    return merged;
  } catch {
    return preferences; // tried again on the next visit
  }
}

/*
  Viewing preferences: on the server for a member (so they follow you to
  every device), in this browser for a guest. Also applies "reduce motion"
  to the whole site: MotionConfig for the motion library, a data attribute
  for CSS (global.css).
*/
export function PreferencesProvider({ children }: { children: ReactNode }) {
  const { user, checking } = useAuth();
  const userId = user?.id ?? null;
  const [guest, setGuest] = useLocalStorage<Partial<Preferences>>(STORAGE_KEY, {});
  const loaded = useAsync(() => (userId === null ? Promise.resolve(null) : loadForAccount()), [userId]);
  // Your edits since loading, on top of what the server sent.
  const [edits, setEdits] = useState<{ userId: number | null; changes: Partial<Preferences> }>({ userId, changes: {} });

  const server = loaded.status === 'success' ? loaded.data : null;
  const mine = edits.userId === userId ? edits.changes : null;
  const preferences = useMemo<Preferences>(
    () => ({ ...DEFAULT_PREFERENCES, ...(userId === null ? guest : { ...server, ...mine }) }),
    [userId, guest, server, mine],
  );

  const { status, reload } = loaded;
  const value = useMemo<PreferencesValue>(
    () => ({
      preferences,
      // Until we know who you are, these may not be your preferences.
      status: checking ? 'loading' : userId === null || status === 'success' ? 'ready' : status,
      retry: reload,
      async update(changes) {
        if (userId === null) {
          setGuest((prev) => ({ ...prev, ...changes }));
          return;
        }
        const put = (next: Partial<Preferences>) =>
          setEdits((prev) => ({ userId, changes: { ...(prev.userId === userId ? prev.changes : {}), ...next } }));
        const before = Object.fromEntries(
          Object.keys(changes).map((key) => [key, preferences[key as keyof Preferences]]),
        ) as Partial<Preferences>;
        put(changes);
        try {
          await savePreferences(changes);
        } catch (error) {
          put(before);
          throw error;
        }
      },
    }),
    [preferences, status, reload, userId, checking, setGuest],
  );

  const { reduceMotion } = preferences;
  useEffect(() => {
    document.documentElement.toggleAttribute('data-reduce-motion', reduceMotion);
  }, [reduceMotion]);

  return (
    <PreferencesContext.Provider value={value}>
      <MotionConfig reducedMotion={reduceMotion ? 'always' : 'user'}>{children}</MotionConfig>
    </PreferencesContext.Provider>
  );
}
