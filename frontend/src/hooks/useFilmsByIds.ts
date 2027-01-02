import { useCallback, useEffect, useRef, useState } from 'react';
import { getMoviesByIds } from '../api/movies';
import type { Movie } from '../types/movie';

type Found = Awaited<ReturnType<typeof getMoviesByIds>>;

/*
  The films of a list of ids that changes while you look at it. What was
  fetched is kept, so adding a film fetches only that one and removing one
  fetches nothing. (useAsync would start over on every change.)
*/
export function useFilmsByIds(ids: number[]) {
  const [found, setFound] = useState<Found>(new Map());
  // Asked for already, so an effect that runs twice doesn't ask twice.
  const asked = useRef(new Set<number>());

  const fetchMissing = useCallback((wanted: number[]) => {
    const missing = wanted.filter((id) => !asked.current.has(id));
    if (missing.length === 0) return;
    for (const id of missing) asked.current.add(id);
    void getMoviesByIds(missing).then((films) => setFound((prev) => new Map([...prev, ...films])));
  }, []);

  useEffect(() => fetchMissing(ids), [ids, fetchMissing]);

  const failed = ids.filter((id) => found.get(id) === 'failed');
  return {
    /** In the order of `ids`; movie null = still loading. */
    films: ids.flatMap((id): { id: number; movie: Movie | null }[] => {
      const film = found.get(id);
      return typeof film === 'string' ? [] : [{ id, movie: film ?? null }];
    }),
    failed: failed.length,
    /** Ask again for those that failed. */
    retry() {
      for (const id of failed) asked.current.delete(id);
      setFound((prev) => new Map([...prev].filter(([id]) => !failed.includes(id))));
      fetchMissing(failed);
    },
  };
}
