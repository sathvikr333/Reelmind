import { getGenres } from '../../api/movies';
import { useAsync } from '../../hooks/useAsync';
import { useSearchActions, useSearchFilters } from '../../hooks/useSearchFilters';
import { ErrorState } from '../ErrorState/ErrorState';
import { FilterChip } from '../FilterChip/FilterChip';
import './Filters.css';

const DECADES = [2020, 2010, 2000, 1990, 1980, 1970];
const RATINGS = [7.5, 8, 8.5];

// The genres never change during a visit, and this opens on every search:
// ask once. A failed call is forgotten, so the next opening tries again.
let asked: ReturnType<typeof getGenres> | null = null;
function genresOnce() {
  asked ??= getGenres().catch((error: unknown) => {
    asked = null;
    throw error;
  });
  return asked;
}

interface FiltersProps {
  /** Before "Reset filters" removes itself, so focus can go somewhere. */
  onReset?: () => void;
}

/*
  Genre, decade and rating chips. They keep no state of their own: they read
  the URL (useSearchFilters) and change it (useSearchActions), so the panel
  under the search box and the one on the results page always agree.
*/
export function Filters({ onReset }: FiltersProps) {
  const { genre, decade, minRating } = useSearchFilters();
  const { toggle, clearFilters } = useSearchActions();
  const genres = useAsync(genresOnce, []);
  const active = genre !== '' || decade !== null || minRating !== null;

  return (
    <div className="filters">
      <fieldset className="filters__group" aria-busy={genres.status === 'loading'}>
        <legend>Genre</legend>
        {genres.status === 'success' &&
          genres.data.map((name) => (
            <FilterChip key={name} label={name} active={genre === name} onToggle={() => toggle('genre', name, genre === name)} />
          ))}
        {genres.status === 'loading' && <span className="filters__wait" aria-hidden="true" />}
        {genres.status === 'error' && <ErrorState message="Could not load the genres." onRetry={genres.reload} />}
      </fieldset>

      <fieldset className="filters__group">
        <legend>Decade</legend>
        {DECADES.map((start) => (
          <FilterChip
            key={start}
            label={`${start}s`}
            active={decade === start}
            onToggle={() => toggle('decade', start, decade === start)}
          />
        ))}
      </fieldset>

      <fieldset className="filters__group">
        <legend>Rating</legend>
        {RATINGS.map((value) => (
          <FilterChip
            key={value}
            label={`${value}+`}
            active={minRating === value}
            onToggle={() => toggle('rating', value, minRating === value)}
          />
        ))}
      </fieldset>

      {active && (
        <button
          type="button"
          className="btn btn--link filters__reset"
          onClick={() => {
            onReset?.();
            clearFilters();
          }}
        >
          Reset filters
        </button>
      )}
    </div>
  );
}
