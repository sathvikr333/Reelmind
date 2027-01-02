import { useState } from 'react';
import { Link } from 'react-router-dom';
import { getMyGroups, GROUP_NOTE_MAX, shareFilm } from '../../api/groups';
import { useAuth } from '../../context/authContext';
import { useFeatures } from '../../context/featuresContext';
import { useAsync } from '../../hooks/useAsync';
import type { Group, GroupFilm } from '../../types/social';
import { ErrorState } from '../ErrorState/ErrorState';
import { errorText } from '../Groups/errorText';
import { Icon } from '../Icon';
import { Modal } from '../Modal/Modal';
import '../Groups/shared.css';
import './ShareWithGroup.css';

interface ShareWithGroupProps {
  movieId: number;
  movieTitle: string;
}

/* "Share with a group" on the film page: recommend the film to the groups
   you're in, or put it on their shared watchlist. */
export function ShareWithGroup({ movieId, movieTitle }: ShareWithGroupProps) {
  const { user, checking, reconnecting, openAuth } = useAuth();
  const [open, setOpen] = useState(false);
  // Still finding out who you are: neither the dialog nor a sign-in prompt yet.
  const unknown = !user && (checking || reconnecting);
  const { features } = useFeatures();
  if (!features.groups) return null;

  return (
    <>
      <button
        type="button"
        className="btn btn--ghost"
        aria-haspopup="dialog"
        aria-disabled={unknown || undefined}
        onClick={() => {
          if (unknown) return;
          if (user) setOpen(true);
          else openAuth('login');
        }}
      >
        <Icon name="users" /> Share with a group
      </button>
      <Modal open={open && !!user} onClose={() => setOpen(false)} label={`Share ${movieTitle} with a group`} size="narrow">
        <div className="sheet">
          <h2 className="sheet__title">Share {movieTitle}</h2>
          {open && user && <GroupChoices movieId={movieId} />}
        </div>
      </Modal>
    </>
  );
}

function GroupChoices({ movieId }: { movieId: number }) {
  const groups = useAsync(getMyGroups, []);

  if (groups.status === 'loading') {
    return (
      <p className="note" role="status">
        Loading your groups…
      </p>
    );
  }
  if (groups.status === 'error') return <ErrorState message="Could not load your groups." onRetry={groups.reload} />;
  if (groups.data.length === 0) {
    return (
      <div className="share__empty">
        <p>You’re not in any groups yet. A group is a place to swap films with friends.</p>
        <Link className="btn btn--primary" to="/groups">
          Find or start a group
        </Link>
      </div>
    );
  }
  return (
    <ul className="share__list">
      {groups.data.map((group) => (
        <ShareRow key={group.id} group={group} movieId={movieId} />
      ))}
    </ul>
  );
}

type Action = 'recommend' | 'watchlist';

function outcome(action: Action, film: GroupFilm): string {
  if (action === 'watchlist') return 'Added to the group watchlist.';
  if (film.mine) return 'Recommended to the group.';
  const who = film.addedBy ? film.addedBy.displayName || film.addedBy.username : 'Someone';
  return `${who} already recommended this film here.`;
}

function ShareRow({ group, movieId }: { group: Group; movieId: number }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<Action | null>(null);
  const [done, setDone] = useState('');
  const [error, setError] = useState('');

  async function share(action: Action) {
    if (busy) return;
    setBusy(action);
    setDone('');
    setError('');
    try {
      // An empty note is left out, so it never wipes one written earlier.
      const change =
        action === 'recommend' ? { recommended: true, note: note.trim() || undefined } : { onWatchlist: true };
      setDone(outcome(action, await shareFilm(group.id, movieId, change)));
    } catch (e) {
      setError(errorText(e, 'That didn’t work. Please try again.'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="share__row">
      <h3 className="share__name">
        <Link to={`/groups/${group.id}`}>{group.name}</Link>
      </h3>
      <label className="field">
        <span>Note with your recommendation (optional)</span>
        <textarea
          rows={2}
          maxLength={GROUP_NOTE_MAX}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          aria-label={`Note with your recommendation (optional), ${group.name}`}
        />
      </label>
      <div className="sheet__actions">
        <button
          type="button"
          className="btn btn--primary btn--small"
          aria-disabled={busy !== null || undefined}
          aria-label={`Recommend to ${group.name}`}
          onClick={() => share('recommend')}
        >
          {busy === 'recommend' ? 'Sharing…' : 'Recommend'}
        </button>
        <button
          type="button"
          className="btn btn--ghost btn--small"
          aria-disabled={busy !== null || undefined}
          aria-label={`Add to the ${group.name} watchlist`}
          onClick={() => share('watchlist')}
        >
          {busy === 'watchlist' ? 'Adding…' : 'Add to watchlist'}
        </button>
      </div>
      <p className="share__done" role="status">
        {done}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
