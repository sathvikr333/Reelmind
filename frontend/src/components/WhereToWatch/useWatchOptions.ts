/*
  One film's watch options in the viewer's country, plus their saved choices.
  The film page calls this once and hands the result to both the button and
  the dialog, so they always agree and opening the dialog asks for nothing new.
*/
import { useRef, useState } from 'react';
import { getWatchOptions, type WatchOptions } from '../../api/providers';
import { useAsync } from '../../hooks/useAsync';
import { useWatchPrefs } from './useWatchPrefs';

export function useWatchOptions(movieId: number) {
  const prefs = useWatchPrefs();
  const { country } = prefs;
  // Kept apart from the answer, so the country list doesn't vanish while the
  // next country loads. It is the same for every country of one film.
  const [regions, setRegions] = useState<string[]>([]);
  // The requests themselves are kept, so going back to a country already seen
  // (or asking twice at the same moment) reuses the first answer.
  const requests = useRef(new Map<string, Promise<WatchOptions>>());

  const result = useAsync(async () => {
    const key = `${movieId}:${country}`;
    let request = requests.current.get(key);
    if (!request) {
      request = getWatchOptions(movieId, country);
      requests.current.set(key, request);
    }
    try {
      const options = await request;
      setRegions(options.regions);
      return options;
    } catch (error) {
      requests.current.delete(key); // so "Try again" really asks again
      throw error;
    }
  }, [movieId, country]);

  return { ...prefs, regions, result };
}

export type WatchState = ReturnType<typeof useWatchOptions>;
