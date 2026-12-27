import { useId, useState, type FormEvent } from 'react';
import { DiaryError } from '../../api/users';
import type { FilmActivity } from '../../hooks/useFilmActivity';
import { Modal } from '../Modal/Modal';
import { StarRating } from '../StarRating/StarRating';
import { localToday } from '../../utils/format';
import './LogWatch.css';

interface LogWatchModalProps {
  open: boolean;
  onClose: () => void;
  onLogged: () => void;
  filmTitle: string;
  activity: FilmActivity;
}

/*
  "I watched this on ...": adds a diary entry. Logging a film again is a
  rewatch, not an error. The stars here are the same rating as on the film
  page (one rating per film), so changing them here changes it there too.
*/
export function LogWatchModal({ open, onClose, onLogged, filmTitle, activity }: LogWatchModalProps) {
  const dateId = useId();
  const [watchedOn, setWatchedOn] = useState(localToday);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const times = activity.mine?.timesWatched ?? 0;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!watchedOn) {
      setError('Pick the day you watched it.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await activity.logWatch(watchedOn);
      onLogged();
      onClose();
    } catch (err) {
      setError(err instanceof DiaryError ? err.message : 'Could not save it. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} label={`Log a watch of ${filmTitle}`} size="narrow">
      <form className="log-watch" onSubmit={handleSubmit} noValidate>
        <p className="log-watch__eyebrow">{times > 0 ? `Rewatch · seen ${times}× before` : 'Add to your diary'}</p>
        <h2 className="log-watch__title">{filmTitle}</h2>

        <div className="log-watch__field">
          <label htmlFor={dateId}>Watched on</label>
          <input
            id={dateId}
            type="date"
            value={watchedOn}
            max={localToday()}
            min="1870-01-01"
            required
            onChange={(event) => setWatchedOn(event.target.value)}
          />
        </div>

        <div className="log-watch__field">
          <span>Your rating</span>
          <StarRating value={activity.mine?.rating ?? 0} onChange={activity.rate} label="Your rating" disabled={!activity.mine} />
        </div>

        {error && (
          <p className="log-watch__error" role="alert">
            {error}
          </p>
        )}

        <div className="log-watch__actions">
          <button type="submit" className="btn btn--primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save to diary'}
          </button>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}
