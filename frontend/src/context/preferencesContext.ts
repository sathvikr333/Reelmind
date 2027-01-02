import { createContext, useContext } from 'react';
import type { Preferences } from '../types/settings';
import type { ShownTheme } from '../utils/theme';

export const DEFAULT_PREFERENCES: Preferences = {
  autoplayTrailers: true,
  hideSpoilers: true,
  reduceMotion: false,
  theme: 'dark',
  favouriteGenres: [],
  notifyConnectionRequest: true,
  notifyConnectionAccepted: true,
  notifyGroupInvite: true,
  notifyGroupRecommendation: true,
  notifyGroupActivity: true,
};

export interface PreferencesValue {
  /** Always usable: the defaults until yours have loaded. */
  preferences: Preferences;
  /** What is on the screen now: with the 'system' theme, what the device uses. */
  shownTheme: ShownTheme;
  /** 'error' = your saved preferences couldn't be loaded, so don't edit them. */
  status: 'loading' | 'ready' | 'error';
  retry: () => void;
  /** Applies at once, and saves one change after the other. If saving fails it
      is undone and the promise rejects, unless you have chosen again since. */
  update: (changes: Partial<Preferences>) => Promise<void>;
}

export const PreferencesContext = createContext<PreferencesValue | null>(null);

export function usePreferences(): PreferencesValue {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error('usePreferences must be used inside <PreferencesProvider>');
  return value;
}
