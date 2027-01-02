import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { SEARCH_PAGE_SIZE, searchMovies } from '../../api/movies';
import { useAsync } from '../../hooks/useAsync';
import { useSearchActions, useSearchFilters } from '../../hooks/useSearchFilters';
import { ErrorState } from '../ErrorState/ErrorState';
import { WakingNotice } from '../ErrorState/WakingNotice';
import { Filters } from '../Filters/Filters';
import { Icon } from '../Icon';
import { PageHeader } from '../PageHeader/PageHeader';
import { MovieCard } from '../MovieCard/MovieCard';
import './SearchResults.css';

/*
  The grid of films that replaces the home rows while a search is active.
  It owns no input: the header has the search box. This component
  reads the search from the URL, shows the matches and lets you narrow them.
*/
export function SearchResults() {
  const { query, genre, decade, minRating } = useSearchFilters();
  const { clearAll } = useSearchActions();
  const [filtering, setFiltering] = useState(false);
  const filtersButton = useRef<HTMLButtonElement>(null);
  // Removing the last filter removes this whole section, and the keyboard
  // focus with the chip that was pressed: carry on from the page instead.
  useEffect(
    () => () => {
      if (document.activeElement === document.body) document.getElementById('main')?.focus({ preventScroll: true });
    },
    [],
  );
  const activeCount = [genre !== '', decade !== null, minRating !== null].filter(Boolean).length;

  const results = useAsync(
    () => searchMovies({ query, genre, decade, minRating }),
    [query, genre, decade, minRating],
  );

  const summary = [query && `“${query}”`, genre, decade && `${decade}s`, minRating && `${minRating}+ rating`]
    .filter(Boolean)
    .join(' · ');

  return (
    <section className="page results" aria-label="Search results">
      <PageHeader eyebrow="Search" title={summary} size="sm">
        <div className="results__status" aria-live="polite">
          {results.status === 'success' && (
            <span>
              {results.data.total} {results.data.total === 1 ? 'film' : 'films'}
              {results.data.total > SEARCH_PAGE_SIZE && ` · showing the top ${SEARCH_PAGE_SIZE}`}
            </span>
          )}
        </div>
        <div className="results__tools">
          <button
            ref={filtersButton}
            type="button"
            className="btn btn--ghost"
            aria-expanded={filtering}
            aria-controls="results-filters"
            onClick={() => setFiltering(!filtering)}
          >
            <Icon name="sliders" /> Filters{activeCount > 0 && ` (${activeCount})`}
          </button>
          <button type="button" className="btn btn--link" onClick={clearAll}>
            Clear all
          </button>
        </div>
        <div id="results-filters" className="results__filters" hidden={!filtering}>
          {filtering && <Filters onReset={() => filtersButton.current?.focus()} />}
        </div>
      </PageHeader>

      {results.status === 'loading' && (
        <div className="film-grid" aria-hidden="true">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="film-grid__skeleton" />
          ))}
        </div>
      )}

      {results.status === 'loading' && <WakingNotice />}
      {results.status === 'error' && <ErrorState message="Search failed." onRetry={results.reload} />}

      {results.status === 'success' && results.data.total === 0 && (
        <div className="results__empty">
          <p className="results__empty-title">Nothing in the archive</p>
          <p>No film matches that. Try fewer filters.</p>
        </div>
      )}

      {results.status === 'success' && results.data.movies.length > 0 && (
        <div className="film-grid">
          {results.data.movies.map((movie, index) => (
            <motion.div
              key={movie.id}
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: Math.min(index, 10) * 0.04, ease: [0.16, 1, 0.3, 1] }}
            >
              <MovieCard movie={movie} />
            </motion.div>
          ))}
        </div>
      )}
    </section>
  );
}
