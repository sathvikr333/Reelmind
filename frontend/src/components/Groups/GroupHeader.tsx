import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { declineInvitation, joinGroup, leaveGroup } from '../../api/groups';
import { backdropUrl } from '../../api/images';
import { ApiError } from '../../api/client';
import { useToast } from '../../context/toastContext';
import type { Group } from '../../types/social';
import { ConfirmDialog } from '../ConfirmDialog/ConfirmDialog';
import { errorText } from './errorText';
import { GroupCover, GroupMeta } from './GroupBits';
import { useFocusTarget } from './useFocusTarget';

interface GroupHeaderProps {
  group: Group;
  onChange: (group: Group) => void;
}

/* Cover, name and the one thing you can do about your membership. */
export function GroupHeader({ group, onChange }: GroupHeaderProps) {
  const navigate = useNavigate();
  const [heading, focusHeading] = useFocusTarget();
  const [busy, setBusy] = useState<'join' | 'decline' | null>(null);
  const [error, setError] = useState('');
  const toast = useToast();
  const [leaving, setLeaving] = useState(false);
  const [ownerHelp, setOwnerHelp] = useState(false);

  // A message, because some of these send you to another page.
  const say = (text: string) => toast.show({ kind: 'success', key: `group:${group.id}`, text });

  async function join() {
    if (busy) return;
    setBusy('join');
    setError('');
    try {
      onChange(await joinGroup(group.id));
      say(`You joined ${group.name}.`);
      focusHeading();
    } catch (e) {
      setError(errorText(e, 'Could not join. Please try again.'));
    } finally {
      setBusy(null);
    }
  }

  async function decline() {
    if (busy) return;
    setBusy('decline');
    setError('');
    try {
      await declineInvitation(group.id);
      say(`Invitation to ${group.name} declined.`);
      if (group.visibility === 'private') navigate('/groups/invitations');
      else {
        onChange({ ...group, invited: false });
        focusHeading();
      }
    } catch (e) {
      setError(errorText(e, 'Could not decline. Please try again.'));
    } finally {
      setBusy(null);
    }
  }

  async function leave() {
    try {
      await leaveGroup(group.id);
    } catch (e) {
      // You became the owner since this page loaded.
      if (e instanceof ApiError && e.code === 'owner_must_stay') {
        onChange({ ...group, myRole: 'owner' });
        setOwnerHelp(true);
        return;
      }
      throw e;
    }
    say(`You left ${group.name}.`);
    // A private group is gone for you; a public one stays readable.
    if (group.visibility === 'private') navigate('/groups');
    else {
      onChange({ ...group, myRole: null, invited: false, memberCount: group.memberCount - 1 });
      navigate(`/groups/${group.id}`);
      focusHeading();
    }
  }

  return (
    <header className="group-hero">
      <GroupCover name={group.name} src={backdropUrl(group.coverPath, 'w1280')} hero />
      <div className="group-hero__text">
        <p className="group-hero__eyebrow">{group.visibility === 'public' ? 'Public group' : 'Private group'}</p>
        <h1 ref={heading} tabIndex={-1} className="group-hero__name">
          {group.name}
        </h1>
        <GroupMeta group={group} />
        {group.description && <p className="group-hero__description">{group.description}</p>}
        <div className="group-hero__actions">
          {group.myRole === null && (
            <>
              {group.invited && <p className="group-hero__invited">You’re invited to this group.</p>}
              <button type="button" className="btn btn--primary" aria-disabled={busy !== null || undefined} onClick={join}>
                {busy === 'join' ? 'Joining…' : group.invited ? 'Accept invitation' : 'Join group'}
              </button>
              {group.invited && (
                <button type="button" className="btn btn--ghost" aria-disabled={busy !== null || undefined} onClick={decline}>
                  {busy === 'decline' ? 'Declining…' : 'Decline'}
                </button>
              )}
            </>
          )}
          {group.myRole === 'owner' && (
            <button type="button" className="btn btn--ghost" aria-expanded={ownerHelp} onClick={() => setOwnerHelp((o) => !o)}>
              Leave group
            </button>
          )}
          {(group.myRole === 'admin' || group.myRole === 'member') && (
            <button type="button" className="btn btn--ghost" onClick={() => setLeaving(true)}>
              Leave group
            </button>
          )}
        </div>
        {group.myRole === 'owner' && ownerHelp && (
          <div className="group-hero__owner">
            <p>You own this group, so you can’t just leave. Make someone else the owner first, or delete the group.</p>
            <p>
              <Link to={`/groups/${group.id}/members`}>Choose a new owner</Link>
              <Link to={`/groups/${group.id}/settings`}>Delete the group</Link>
            </p>
          </div>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <ConfirmDialog
        open={leaving}
        title={`Leave ${group.name}?`}
        confirmLabel="Leave group"
        onClose={() => setLeaving(false)}
        onConfirm={leave}
      >
        <p>
          Your votes will stop counting. Films you recommended stay.
          {group.visibility === 'private' && ' You will need a new invitation to come back.'}
        </p>
      </ConfirmDialog>
    </header>
  );
}
