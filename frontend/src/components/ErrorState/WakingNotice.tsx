import { useEffect, useState } from 'react';

const SLOW_AFTER_MS = 5000;

/* Put inside a loading state. The free API host sleeps when idle, so after a
   few seconds say why nothing has appeared yet. */
export function WakingNotice() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return slow ? (
    <p className="waking" role="status">
      Waking the server…
    </p>
  ) : null;
}
