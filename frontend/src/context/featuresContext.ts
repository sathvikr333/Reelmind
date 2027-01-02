import { createContext, useContext } from 'react';
import { ALL_FEATURES } from '../api/settings';
import type { Features } from '../types/settings';

export interface FeaturesValue {
  /** Until the server has answered (or if it can't), everything counts as on. */
  features: Features;
  status: 'loading' | 'success' | 'error';
  reload: () => void;
}

export const FeaturesContext = createContext<FeaturesValue>({
  features: ALL_FEATURES,
  status: 'loading',
  reload: () => {},
});

/** What this server has switched on, asked once for the whole site. */
export const useFeatures = () => useContext(FeaturesContext);
