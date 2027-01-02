import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { discoverGroups, joinGroup } from '../../api/groups';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { usePaged } from '../../hooks/usePaged';
import type { Group } from '../../types/social';
import { ErrorState } from '../ErrorState/ErrorState';
import { WakingNotice } from '../ErrorState/WakingNotice';
import { ShowMore } from '../ShowMore/ShowMore';
import { errorText } from './errorText';
import { GroupCard } from './GroupCard';
import { GroupCardsSkeleton } from './GroupSkeletons';

export function DiscoverGroups() {
  const [text, setText] = useState('');
  const query = useDebouncedValue(text.trim(), 300);
  const paged = usePaged<Group>((cursor) => discoverGroups(query, cursor), query);

  const found = paged.status === 'success';
  let status = '';
  if (paged.status === 'loading') status = 'Looking for groups…';
  else if (found && paged.items.length > 0) {
    status = `${paged.items.length} ${paged.items.length === 1 ? 'group' : 'groups'} shown.`;
  } else if (found) {
    status = query ? `No public group matches “${query}”.` : 'There are no new public groups to join right now.';
  }

  return (
    <>
      <label className="field groups__search">
        <span>Search public groups by name</span>
        <input type="search" autoComplete="off" maxLength={60} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <h2 className="visually-hidden">Public groups</h2>
      {/* Always here, only its words change, so screen readers hear them. */}
      <p className={found && paged.items.length === 0 ? 'note' : 'visually-hidden'} role="status">
        {status}
      </p>
      {paged.status === 'loading' && (
        <>
          <div aria-hidden="true">
            <GroupCardsSkeleton actions />
          </div>
          <WakingNotice />
        </>
      )}
      {paged.status === 'error' && <ErrorState message="Could not load public groups." onRetry={paged.reload} />}
      {found && (
        <>
          <ul className="group-grid">
            {paged.items.map((group) => (
              <GroupCard key={group.id} group={group}>
                <Join group={group} />
              </GroupCard>
            ))}
          </ul>
          <ShowMore paged={paged} />
        </>
      )}
    </>
  );
}

function Join({ group }: { group: Group }) {
  const [busy, setBusy] = useState(false);
  const [joined, setJoined] = useState(false);
  const [error, setError] = useState('');
  const link = useRef<HTMLAnchorElement>(null);

  // The Join button is replaced by a link: take the focus along.
  useEffect(() => {
    if (joined) link.current?.focus();
  }, [joined]);

  async function join() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await joinGroup(group.id);
      setJoined(true);
    } catch (e) {
      setError(errorText(e, 'Could not join. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {joined ? (
        <Link ref={link} className="btn btn--ghost btn--small" to={`/groups/${group.id}`}>
          Joined. Open {group.name}
        </Link>
      ) : (
        <button type="button" className="btn btn--primary btn--small" aria-disabled={busy || undefined} onClick={join}>
          {busy ? 'Joining…' : 'Join'} <span className="visually-hidden">{group.name}</span>
        </button>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
