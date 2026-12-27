import { motion } from 'motion/react';
import { SEARCH_PAGE_SIZE, searchMovies } from '../../api/movies';
import { useAsync } from '../../hooks/useAsync';
import { useSearchActions, useSearchFilters } from '../../hooks/useSearchFilters';
import { ErrorState } from '../ErrorState/ErrorState';
import { WakingNotice } from '../ErrorState/WakingNotice';
import { PageHeader } from '../PageHeader/PageHeader';
import { MovieCard } from '../MovieCard/MovieCard';
import './SearchResults.css';

/*
  The grid of films that replaces the home rows while a search is active.
  It owns no input: the header has the search box and the filter popover.
  This component only reads the filters (from the URL) and shows the matches.
*/
export function SearchResults() {
  const { query, genre, decade, minRating } = useSearchFilters();
  const { clearAll } = useSearchActions();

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
          <button type="button" className="btn btn--link" onClick={clearAll}>
            Clear all
          </button>
        </div>
      </PageHeader>

      {results.status === 'loading' && (
        <div className="results__grid" aria-hidden="true">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="results__skeleton" />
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
        <div className="results__grid">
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
