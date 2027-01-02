import { useState } from 'react';
import { Link } from 'react-router-dom';
import { getSentInvitations, inviteToGroup, withdrawInvitation } from '../../api/groups';
import { getConnections } from '../../api/people';
import { useToast } from '../../context/toastContext';
import { usePaged } from '../../hooks/usePaged';
import type { Person } from '../../types/social';
import { ErrorState } from '../ErrorState/ErrorState';
import { PersonRow } from '../PersonRow/PersonRow';
import { ShowMore } from '../ShowMore/ShowMore';
import { errorText } from './errorText';
import { useEditable } from './useEditable';
import { useFocusTarget } from './useFocusTarget';

interface InvitePanelProps {
  groupId: number;
  me: string;
  /** Usernames already in the group. */
  members: string[];
}

/* For owners and admins: invite your connections, or take an invitation back. */
export function InvitePanel({ groupId, me, members }: InvitePanelProps) {
  const sent = useEditable(() => getSentInvitations(groupId), [groupId]);
  const connections = usePaged<Person>((cursor) => getConnections(me, cursor), me);
  const toast = useToast();
  const say = (person: Person, text: string) =>
    toast.show({ kind: 'success', key: `invitation:${groupId}:${person.username}`, text });
  const [sentHeading, focusSent] = useFocusTarget();
  const [inviteHeading, focusInvite] = useFocusTarget();

  const taken = new Set([...members, ...(sent.data ?? []).map((i) => i.person.username)]);
  const invitable = connections.items.filter((p) => !taken.has(p.username));

  async function invite(person: Person) {
    await inviteToGroup(groupId, person.username);
    const invitedBy: Person = { username: me, displayName: null, avatarUrl: null };
    sent.update((list) => [{ person, invitedBy, createdAt: new Date().toISOString() }, ...list]);
    say(person, `Invitation sent to ${person.displayName || person.username}.`);
    focusInvite();
  }

  async function withdraw(person: Person) {
    await withdrawInvitation(groupId, person.username);
    sent.update((list) => list.filter((i) => i.person.username !== person.username));
    say(person, `Invitation to ${person.displayName || person.username} withdrawn.`);
    focusSent();
  }

  const loading = sent.status === 'loading' || connections.status === 'loading';
  const failed = sent.status === 'error' || connections.status === 'error';

  return (
    <>
      <section>
        <h2 ref={inviteHeading} tabIndex={-1} className="group-section__title">
          Invite your connections
        </h2>
        {loading && (
          <p className="note" role="status">
            Loading…
          </p>
        )}
        {failed && (
          <ErrorState
            message="Could not load invitations."
            onRetry={() => {
              sent.reload();
              connections.reload();
            }}
          />
        )}
        {!loading && !failed && (
          <>
            {invitable.length === 0 ? (
              <p className="note">
                Nobody left to invite here. <Link to="/connections">Find more people to connect with</Link>.
              </p>
            ) : (
              <ul className="card-panel group-people">
                {invitable.map((person) => (
                  <Row key={person.username} person={person} label="Invite" busyLabel="Inviting…" act={invite} />
                ))}
              </ul>
            )}
            <ShowMore paged={connections} />
          </>
        )}
      </section>
      {sent.data && (
        <section>
          <h2 ref={sentHeading} tabIndex={-1} className="group-section__title">
            Waiting for an answer
          </h2>
          {sent.data.length === 0 ? (
            <p className="note">No invitations waiting.</p>
          ) : (
            <ul className="card-panel group-people">
              {sent.data.map(({ person }) => (
                <Row key={person.username} person={person} label="Withdraw" busyLabel="Withdrawing…" act={withdraw} />
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

interface RowProps {
  person: Person;
  label: string;
  busyLabel: string;
  act: (person: Person) => Promise<void>;
}

function Row({ person, label, busyLabel, act }: RowProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function click() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await act(person);
    } catch (e) {
      setError(errorText(e, 'That didn’t work. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li>
      <PersonRow person={person}>
        <button
          type="button"
          className="btn btn--ghost btn--small"
          aria-disabled={busy || undefined}
          aria-label={`${label}: ${person.displayName || person.username}`}
          onClick={click}
        >
          {busy ? busyLabel : label}
        </button>
      </PersonRow>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
