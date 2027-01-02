import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { MovieFilters } from '../api/movies';

/** "2010" -> 2010, missing or junk -> null. URL values are always strings. */
function toNumber(value: string | null): number | null {
  if (value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/*
  READ the search filters from the URL:  /?q=nolan&genre=Sci-Fi&decade=2010&rating=8

  The URL is the single source of truth, so any component can call this and
  see the same filters (the header asks for the text, the filter panel for
  the chips, the home page "is a search active?"). Nothing is copied into
  state, so nothing can drift out of sync.
*/
export function useSearchFilters(): MovieFilters & { hasFilters: boolean } {
  const [params] = useSearchParams();

  const query = params.get('q') ?? '';
  const genre = params.get('genre') ?? '';
  const decade = toNumber(params.get('decade'));
  const minRating = toNumber(params.get('rating'));

  return {
    query,
    genre,
    decade,
    minRating,
    hasFilters: query !== '' || genre !== '' || decade !== null || minRating !== null,
  };
}

/*
  CHANGE the filters. Results are shown on the home page, so every change
  navigates to "/" with the new query string. That way searching from the
  Watchlist page takes you to the results automatically.
*/
export function useSearchActions() {
  const navigate = useNavigate();
  const location = useLocation();

  // Keep the latest location in a ref so the functions below can stay stable
  // (their identity doesn't change on every navigation).
  const locationRef = useRef(location);
  useEffect(() => {
    locationRef.current = location;
  });

  const apply = useCallback(
    (mutate: (next: URLSearchParams) => void, replace = false) => {
      const next = new URLSearchParams(locationRef.current.search);
      mutate(next);
      const search = next.toString();
      navigate({ pathname: '/', search: search ? `?${search}` : '' }, { replace: replace && locationRef.current.pathname === '/' });
    },
    [navigate],
  );

  /** Typing: replace the history entry so every keystroke isn't a Back step. */
  const setQuery = useCallback(
    (text: string) =>
      apply((next) => {
        if (text.trim()) next.set('q', text.trim());
        else next.delete('q');
      }, true),
    [apply],
  );

  /** Clicking an active chip clears that filter; clicking another sets it. */
  const toggle = useCallback(
    (key: 'genre' | 'decade' | 'rating', value: string | number, isActive: boolean) =>
      apply((next) => {
        if (isActive) next.delete(key);
        else next.set(key, String(value));
      }),
    [apply],
  );

  const clearAll = useCallback(() => apply((next) => [...next.keys()].forEach((k) => next.delete(k))), [apply]);

  /** The chips only: what was typed stays. */
  const clearFilters = useCallback(
    () => apply((next) => ['genre', 'decade', 'rating'].forEach((k) => next.delete(k))),
    [apply],
  );

  return { setQuery, toggle, clearFilters, clearAll };
}
