import { useRef, useState, type RefObject } from 'react';
import { posterUrl } from '../../api/images';
import { searchMovies } from '../../api/movies';
import { useAsync } from '../../hooks/useAsync';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import type { Movie } from '../../types/movie';
import { releaseYear } from '../../utils/format';
import { ErrorState } from '../ErrorState/ErrorState';
import './FilmPicker.css';

const MIN_LENGTH = 2;
const SHOWN = 8;

interface FilmPickerProps {
  label: string;
  onPick: (movie: Movie) => void;
  /** For a parent that needs to send the focus to the search box. */
  inputRef?: RefObject<HTMLInputElement | null>;
}

const search = (query: string) => searchMovies({ query, genre: '', decade: null, minRating: null });

/* Type a title, press one of the results. It holds no choice itself: the
   parent decides what picking a film means. Safe to put inside a form. */
export function FilmPicker({ label, onPick, inputRef }: FilmPickerProps) {
  const ownRef = useRef<HTMLInputElement>(null);
  const input = inputRef ?? ownRef;
  const [text, setText] = useState('');
  const typed = text.trim();
  const query = useDebouncedValue(typed, 300);
  const long = query.length >= MIN_LENGTH;
  const found = useAsync(() => (long ? search(query) : Promise.resolve(null)), [query]);
  const waiting = typed !== query || found.status === 'loading';
  const films = !waiting && found.status === 'success' && found.data ? found.data.movies.slice(0, SHOWN) : null;

  let status = '';
  if (typed.length >= MIN_LENGTH) {
    if (waiting) status = 'Searching…';
    else if (films) {
      status = films.length === 0 ? 'No films found.' : `${films.length} ${films.length === 1 ? 'film' : 'films'} found.`;
    }
  }

  return (
    <div className="picker">
      <label className="field">
        <span>{label}</span>
        <input
          ref={input}
          type="search"
          autoComplete="off"
          maxLength={100}
          value={text}
          onChange={(e) => setText(e.target.value)}
          // Enter must not send the surrounding form.
          onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
        />
      </label>
      <p className="picker__status" role="status">
        {status}
      </p>
      {!waiting && found.status === 'error' && <ErrorState message="Could not search films." onRetry={found.reload} />}
      {films && films.length > 0 && (
        <ul className="picker__list">
          {films.map((movie) => (
            <li key={movie.id}>
              <button
                type="button"
                className="picker__film"
                onClick={() => {
                  setText('');
                  input.current?.focus(); // the results are about to go
                  onPick(movie);
                }}
              >
                <span className="picker__poster" aria-hidden="true">
                  {movie.posterPath && <img src={posterUrl(movie.posterPath, 'w185')} alt="" loading="lazy" />}
                </span>
                <span className="picker__title">{movie.title}</span>
                <span className="picker__year">{releaseYear(movie)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
