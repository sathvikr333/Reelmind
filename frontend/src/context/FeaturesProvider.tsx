import { useMemo, useState, type ReactNode } from 'react';
import { ALL_FEATURES, getFeatures } from '../api/settings';
import { StagingRibbon } from '../components/StagingRibbon/StagingRibbon';
import { useAsync } from '../hooks/useAsync';
import type { Features } from '../types/settings';
import { useAuth } from './authContext';
import { FeaturesContext, type FeaturesValue } from './featuresContext';

const notYet = () => new Promise<Features>(() => {});

/* Inside AuthProvider: some features are on for a few members only, so the
   question is asked once it is known who you are, and again for someone else. */
export function FeaturesProvider({ children }: { children: ReactNode }) {
  const { user, checking } = useAuth();
  const answer = useAsync(checking ? notYet : getFeatures, [checking, user?.id]);
  const { status, reload } = answer;
  // While it is asked again, the last answer counts: nothing flashes on and off.
  const [last, setLast] = useState(ALL_FEATURES);
  if (answer.status === 'success' && answer.data !== last) setLast(answer.data);
  const features = answer.status === 'success' ? answer.data : last;
  const value = useMemo<FeaturesValue>(() => ({ features, status, reload }), [features, status, reload]);

  return (
    <FeaturesContext.Provider value={value}>
      {children}
      {features.environment === 'staging' && <StagingRibbon />}
    </FeaturesContext.Provider>
  );
}
