import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MotionConfig } from 'motion/react';
import { getSessionUserId } from '../api/client';
import { getSettings, savePreferences } from '../api/settings';
import { useAsync } from '../hooks/useAsync';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { useMediaQuery } from '../hooks/useMediaQuery';
import type { Preferences } from '../types/settings';
import { DEVICE_IS_LIGHT, lastTheme, rememberTheme, showTheme, type ShownTheme } from '../utils/theme';
import { useAuth } from './authContext';
import { DEFAULT_PREFERENCES, PreferencesContext, type PreferencesValue } from './preferencesContext';
import { storage } from '../utils/storage';

interface Saves {
  userId: number | null;
  wanted: Partial<Preferences>;
  saved: Partial<Preferences>;
  last: Promise<void>;
}

const STORAGE_KEY = 'reelmind.preferences';

/** What this browser saved as a guest (or before preferences moved to the
    server) that the account still has at its default: copied over once. */
async function loadForAccount(): Promise<Preferences> {
  const { preferences } = await getSettings();
  let local: Partial<Preferences> = {};
  try {
    local = JSON.parse(storage.get(STORAGE_KEY) ?? '{}') as Partial<Preferences>;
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
    storage.remove(STORAGE_KEY);
    return preferences;
  }
  try {
    const merged = await savePreferences(changes);
    storage.remove(STORAGE_KEY);
    return merged;
  } catch {
    return preferences; // tried again on the next visit
  }
}

/*
  Viewing preferences: on the server for a member (so they follow you to
  every device), in this browser for a guest. Also applies "reduce motion"
  to the whole site: MotionConfig for the motion library, a data attribute
  for CSS (global.css). And the theme: this browser keeps showing the last one
  until a member's own has arrived, and after signing out, so it never flashes.
*/
export function PreferencesProvider({ children }: { children: ReactNode }) {
  const { user, checking } = useAuth();
  const userId = user?.id ?? null;
  const [guest, setGuest] = useLocalStorage<Partial<Preferences>>(STORAGE_KEY, {});
  const loaded = useAsync(() => (userId === null ? Promise.resolve(null) : loadForAccount()), [userId]);
  // Your edits since loading, on top of what the server sent.
  const [edits, setEdits] = useState<{ userId: number | null; changes: Partial<Preferences> }>({ userId, changes: {} });

  // What was asked for, what the server has confirmed, and the last save.
  const sent = useRef<Saves>({ userId, wanted: {}, saved: {}, last: Promise.resolve() });

  const server = loaded.status === 'success' ? loaded.data : null;
  const mine = edits.userId === userId ? edits.changes : null;
  // For a guest the choice IS what this browser remembers.
  const [deviceTheme, setDeviceTheme] = useState(lastTheme);
  const theme = (userId === null ? null : (mine?.theme ?? server?.theme)) ?? deviceTheme;
  if (theme !== deviceTheme) setDeviceTheme(theme);
  const preferences = useMemo<Preferences>(
    () => ({ ...DEFAULT_PREFERENCES, ...(userId === null ? guest : { ...server, ...mine }), theme }),
    [userId, guest, server, mine, theme],
  );
  const deviceIsLight = useMediaQuery(DEVICE_IS_LIGHT);
  const shownTheme: ShownTheme = theme === 'system' ? (deviceIsLight ? 'light' : 'dark') : theme;

  const { status, reload } = loaded;
  const value = useMemo<PreferencesValue>(
    () => ({
      preferences,
      shownTheme,
      // Until we know who you are, these may not be your preferences.
      status: checking ? 'loading' : userId === null || status === 'success' ? 'ready' : status,
      retry: reload,
      async update(changes) {
        if (userId === null) {
          setGuest((prev) => ({ ...prev, ...changes }));
          if (changes.theme) setDeviceTheme(changes.theme);
          return;
        }
        const owner = getSessionUserId();
        const put = (next: Partial<Preferences>) =>
          setEdits((prev) => ({ userId, changes: { ...(prev.userId === userId ? prev.changes : {}), ...next } }));
        put(changes); // at once, also while an earlier save is on its way
        if (sent.current.userId !== userId) sent.current = { userId, wanted: {}, saved: {}, last: Promise.resolve() };
        const mySaves = sent.current;
        Object.assign(mySaves.wanted, changes);
        const keys = Object.keys(changes) as (keyof Preferences)[];
        const stillWanted = () => keys.some((key) => mySaves.wanted[key] === changes[key]);

        const save = async () => {
          // Chosen again meanwhile, or somebody else is signed in now.
          if (!stillWanted() || getSessionUserId() !== owner) return;
          try {
            await savePreferences(changes);
            Object.assign(mySaves.saved, changes);
          } catch (error) {
            if (!stillWanted()) return; // the newer choice says how it went
            const back = keys.map((key) => [key, mySaves.saved[key] ?? server?.[key] ?? DEFAULT_PREFERENCES[key]]);
            put(Object.fromEntries(back) as Partial<Preferences>);
            throw error;
          }
        };
        // One at a time: quick clicks must not overtake each other.
        const result = mySaves.last.then(save);
        mySaves.last = result.catch(() => undefined);
        return result;
      },
    }),
    [preferences, shownTheme, status, reload, userId, checking, setGuest, server],
  );

  const { reduceMotion } = preferences;
  useEffect(() => {
    document.documentElement.toggleAttribute('data-reduce-motion', reduceMotion);
  }, [reduceMotion]);

  // Before the paint, or everything would be drawn once in the old colours.
  useLayoutEffect(() => showTheme(shownTheme), [shownTheme]);
  useEffect(() => rememberTheme(theme), [theme]);

  return (
    <PreferencesContext.Provider value={value}>
      <MotionConfig reducedMotion={reduceMotion ? 'always' : 'user'}>{children}</MotionConfig>
    </PreferencesContext.Provider>
  );
}
