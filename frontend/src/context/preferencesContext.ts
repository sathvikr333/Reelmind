import { createContext, useContext } from 'react';
import type { Preferences } from '../types/settings';

export const DEFAULT_PREFERENCES: Preferences = {
  autoplayTrailers: true,
  hideSpoilers: true,
  reduceMotion: false,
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
  /** 'error' = your saved preferences couldn't be loaded, so don't edit them. */
  status: 'loading' | 'ready' | 'error';
  retry: () => void;
  /** Applies at once; if saving fails it is undone and the promise rejects. */
  update: (changes: Partial<Preferences>) => Promise<void>;
}

export const PreferencesContext = createContext<PreferencesValue | null>(null);

export function usePreferences(): PreferencesValue {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error('usePreferences must be used inside <PreferencesProvider>');
  return value;
}
