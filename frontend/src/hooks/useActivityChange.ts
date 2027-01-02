import { useEffect, useRef } from 'react';
import { onActivity, type ActivityChange } from '../api/undo';

/** Calls `listener` when your reviews or diary changed elsewhere, while this is on screen. */
export function useActivityChange(listener: (change: ActivityChange) => void) {
  const latest = useRef(listener);
  useEffect(() => {
    latest.current = listener;
  });
  useEffect(() => onActivity((change) => latest.current(change)), []);
}
