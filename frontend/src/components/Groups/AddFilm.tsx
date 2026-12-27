import { useState } from 'react';
import { GROUP_NOTE_MAX, shareFilm, type GroupFilmView } from '../../api/groups';
import type { Movie } from '../../types/movie';
import type { GroupFilm } from '../../types/social';
import { FilmPicker } from '../FilmPicker/FilmPicker';
import { Modal } from '../Modal/Modal';
import { errorText } from './errorText';
import './shared.css';

interface AddFilmProps {
  groupId: number;
  view: GroupFilmView;
  onAdded: (film: GroupFilm) => void;
}

export function AddFilmDialog({ open, onClose, ...props }: AddFilmProps & { open: boolean; onClose: () => void }) {
  const title = props.view === 'recommended' ? 'Recommend a film' : 'Add to the group watchlist';
  return (
    <Modal open={open} onClose={onClose} label={title} size="narrow">
      <div className="sheet">
        <h2 className="sheet__title">{title}</h2>
        {open && <AddFilmForm {...props} />}
      </div>
    </Modal>
  );
}

function AddFilmForm({ groupId, view, onAdded }: AddFilmProps) {
  const [movie, setMovie] = useState<Movie | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function add() {
    if (busy || !movie) return;
    setBusy(true);
    setError('');
    try {
      const change =
        view === 'recommended' ? { recommended: true, note: note.trim() || undefined } : { onWatchlist: true };
      onAdded(await shareFilm(groupId, movie.id, change));
    } catch (e) {
      setError(errorText(e, 'Could not add it. Please try again.'));
      setBusy(false);
    }
  }

  return (
    <>
      <FilmPicker label="Search for a film" onPick={setMovie} />
      <p role="status">{movie && `Chosen: ${movie.title}`}</p>
      {movie && (
        <>
          {view === 'recommended' && (
            <label className="field">
              <span>Why should they watch it? (optional)</span>
              <textarea rows={3} maxLength={GROUP_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          )}
          <div className="sheet__actions">
            <button type="button" className="btn btn--primary" aria-disabled={busy || undefined} onClick={add}>
              {busy ? 'Adding…' : view === 'recommended' ? 'Recommend it' : 'Add to watchlist'}
            </button>
          </div>
        </>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
