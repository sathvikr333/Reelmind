import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { declineInvitation, joinGroup } from '../../api/groups';
import { useToast } from '../../context/toastContext';
import type { GroupInvitation } from '../../types/social';
import { ErrorState } from '../ErrorState/ErrorState';
import { errorText } from './errorText';
import { GroupCard } from './GroupCard';
import { useFocusTarget } from './useFocusTarget';

interface InvitationsProps {
  status: 'loading' | 'success' | 'error';
  /** Those still waiting for an answer. */
  invitations: GroupInvitation[];
  onRetry: () => void;
  onAnswered: (groupId: number) => void;
}

export function Invitations({ status, invitations, onRetry, onAnswered }: InvitationsProps) {
  const [heading, focusHeading] = useFocusTarget();
  const toast = useToast();
  const navigate = useNavigate();

  if (status === 'loading') {
    return (
      <p className="note" role="status">
        Loading invitations…
      </p>
    );
  }
  if (status === 'error') return <ErrorState message="Could not load your invitations." onRetry={onRetry} />;

  function answered(invitation: GroupInvitation, accepted: boolean) {
    const { id, name } = invitation.group;
    toast.show({
      kind: 'success',
      key: `group:${id}`,
      text: accepted ? `You joined ${name}.` : `Invitation to ${name} declined.`,
      action: accepted ? { label: 'Open group', run: () => navigate(`/groups/${id}`) } : undefined,
    });
    onAnswered(id);
    focusHeading();
  }

  return (
    <>
      <h2 ref={heading} tabIndex={-1} className="visually-hidden">
        Invitations
      </h2>
      {invitations.length === 0 ? (
        <p className="note">No invitations waiting.</p>
      ) : (
        <ul className="group-grid">
          {invitations.map((invitation) => (
            <Invitation key={invitation.group.id} invitation={invitation} onAnswered={answered} />
          ))}
        </ul>
      )}
    </>
  );
}

interface InvitationProps {
  invitation: GroupInvitation;
  onAnswered: (invitation: GroupInvitation, accepted: boolean) => void;
}

function Invitation({ invitation, onAnswered }: InvitationProps) {
  const { group, invitedBy } = invitation;
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);
  const [error, setError] = useState('');

  async function answer(choice: 'accept' | 'decline') {
    if (busy) return;
    setBusy(choice);
    setError('');
    try {
      await (choice === 'accept' ? joinGroup(group.id) : declineInvitation(group.id));
      onAnswered(invitation, choice === 'accept');
    } catch (e) {
      setError(errorText(e, 'That didn’t work. Please try again.'));
      setBusy(null);
    }
  }

  return (
    <GroupCard group={group}>
      <p className="group-card__from">
        Invited by <Link to={`/u/${invitedBy.username}`}>{invitedBy.displayName || invitedBy.username}</Link>
      </p>
      <button
        type="button"
        className="btn btn--primary btn--small"
        aria-disabled={busy !== null || undefined}
        onClick={() => answer('accept')}
      >
        {busy === 'accept' ? 'Joining…' : 'Accept'} <span className="visually-hidden">invitation to {group.name}</span>
      </button>
      <button
        type="button"
        className="btn btn--ghost btn--small"
        aria-disabled={busy !== null || undefined}
        onClick={() => answer('decline')}
      >
        {busy === 'decline' ? 'Declining…' : 'Decline'} <span className="visually-hidden">invitation to {group.name}</span>
      </button>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </GroupCard>
  );
}
