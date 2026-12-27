import { useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { getBlocks, unblock } from '../../api/people';
import { useAsync } from '../../hooks/useAsync';
import { Avatar } from '../Avatar/Avatar';
import { ErrorState } from '../ErrorState/ErrorState';

/* People you blocked. Their profile is closed to you until you unblock them,
   so the names here are not links. */
export function BlockedMembers() {
  const blocks = useAsync(getBlocks, []);
  const [gone, setGone] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const people = blocks.status === 'success' ? blocks.data.filter((p) => !gone.includes(p.username)) : [];

  async function release(username: string) {
    if (busy) return;
    setBusy(username);
    setError('');
    setMessage('');
    try {
      await unblock(username);
      setGone((g) => [...g, username]);
      setMessage(`Unblocked @${username}.`);
      heading.current?.focus(); // the row, and its button, are about to go
    } catch (e) {
      setError(e instanceof ApiError && typeof e.detail === 'string' ? e.detail : `Couldn’t unblock @${username}.`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="card-panel">
      <h3 className="settings__heading" ref={heading} tabIndex={-1}>
        Blocked members
      </h3>
      <p className="settings__note">Neither of you sees the other. Blocking someone also ends your connection.</p>
      {blocks.status === 'loading' && <p className="settings__note">Loading blocked members…</p>}
      {blocks.status === 'error' && (
        <ErrorState message="Couldn’t load your blocked members." onRetry={blocks.reload} />
      )}
      {blocks.status === 'success' && people.length === 0 && <p className="settings__note">You haven’t blocked anyone.</p>}
      <ul className="settings__list">
        {people.map((person) => (
          <li key={person.username}>
            <Avatar name={person.displayName || person.username} src={person.avatarUrl} size={40} />
            <span className="settings__item">
              <strong>{person.displayName || person.username}</strong>
              <small>@{person.username}</small>
            </span>
            <button
              type="button"
              className="btn btn--ghost btn--small"
              aria-disabled={busy === person.username || undefined}
              aria-label={`Unblock @${person.username}`}
              onClick={() => release(person.username)}
            >
              {busy === person.username ? 'Unblocking…' : 'Unblock'}
            </button>
          </li>
        ))}
      </ul>
      <p className="settings__ok" role="status">
        {message}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
