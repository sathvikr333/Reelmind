import { useState } from 'react';
import { getMembers, removeMember, setRole, transferGroup } from '../../api/groups';
import type { Group, GroupMember } from '../../types/social';
import { ConfirmDialog } from '../ConfirmDialog/ConfirmDialog';
import { ErrorState } from '../ErrorState/ErrorState';
import { PersonRow } from '../PersonRow/PersonRow';
import { errorText } from './errorText';
import { ROLE_NAMES } from './roles';
import { InvitePanel } from './InvitePanel';
import { useEditable } from './useEditable';
import { useFocusTarget } from './useFocusTarget';

interface GroupMembersProps {
  group: Group;
  /** Your username. */
  me: string;
  onChange: (group: Group) => void;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const nameOf = (m: GroupMember) => m.person.displayName || m.person.username;

/* Who is here. The buttons follow backend/app/routers/groups.py: the owner
   appoints admins, hands the group over and removes anyone; an admin removes
   members only. The server checks all of it again. */
export function GroupMembers({ group, me, onChange }: GroupMembersProps) {
  const members = useEditable(() => getMembers(group.id), [group.id]);
  const [confirm, setConfirm] = useState<{ kind: 'remove' | 'transfer'; member: GroupMember } | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  const [heading, focusHeading] = useFocusTarget();
  const isOwner = group.myRole === 'owner';
  const manages = isOwner || group.myRole === 'admin';

  async function toggleAdmin(member: GroupMember) {
    if (busy) return;
    const { username } = member.person;
    setBusy(username);
    setError('');
    setSaid('');
    try {
      const updated = await setRole(group.id, username, member.role === 'admin' ? 'member' : 'admin');
      members.update((list) => list.map((m) => (m.person.username === username ? updated : m)));
      setSaid(`${nameOf(member)} is now ${updated.role === 'admin' ? 'an admin' : 'a member'}.`);
    } catch (e) {
      setError(errorText(e, 'Could not change the role. Please try again.'));
    } finally {
      setBusy('');
    }
  }

  async function confirmed() {
    const { kind, member } = confirm!;
    const { username } = member.person;
    if (kind === 'remove') {
      await removeMember(group.id, username);
      members.update((list) => list.filter((m) => m.person.username !== username));
      onChange({ ...group, memberCount: group.memberCount - 1 });
      setSaid(`${nameOf(member)} was removed.`);
    } else {
      const updated = await transferGroup(group.id, username);
      members.update((list) =>
        list.map((m) => {
          if (m.person.username === username) return { ...m, role: 'owner' };
          return same(m.person.username, me) ? { ...m, role: 'admin' } : m;
        }),
      );
      onChange(updated);
      setSaid(`${nameOf(member)} now owns the group. You are an admin.`);
    }
    focusHeading();
  }

  return (
    <div className="group-members">
      <section>
        <h2 ref={heading} tabIndex={-1} className="group-section__title">
          Members
        </h2>
        <p className="visually-hidden" role="status">
          {said}
        </p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {members.status === 'loading' && (
          <p className="note" role="status">
            Loading members…
          </p>
        )}
        {members.status === 'error' && <ErrorState message="Could not load the members." onRetry={members.reload} />}
        {members.data && (
          <ul className="card-panel group-people">
            {members.data.map((member) => {
              const { username } = member.person;
              const other = !same(username, me) && member.role !== 'owner';
              return (
                <li key={username}>
                  <PersonRow person={member.person} detail={`${ROLE_NAMES[member.role]} · @${username}`}>
                    {other && isOwner && (
                      <>
                        <button
                          type="button"
                          className="btn btn--ghost btn--small"
                          aria-disabled={busy === username || undefined}
                          aria-label={`${member.role === 'admin' ? 'Make member' : 'Make admin'}: ${nameOf(member)}`}
                          onClick={() => toggleAdmin(member)}
                        >
                          {member.role === 'admin' ? 'Make member' : 'Make admin'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--link btn--small"
                          aria-label={`Make owner: ${nameOf(member)}`}
                          onClick={() => setConfirm({ kind: 'transfer', member })}
                        >
                          Make owner
                        </button>
                      </>
                    )}
                    {other && (isOwner || (manages && member.role === 'member')) && (
                      <button
                        type="button"
                        className="btn btn--link btn--small"
                        aria-label={`Remove: ${nameOf(member)}`}
                        onClick={() => setConfirm({ kind: 'remove', member })}
                      >
                        Remove
                      </button>
                    )}
                  </PersonRow>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {manages && members.data && (
        <InvitePanel groupId={group.id} me={me} members={members.data.map((m) => m.person.username)} />
      )}
      <ConfirmDialog
        open={confirm !== null}
        title={
          confirm?.kind === 'transfer'
            ? `Make ${nameOf(confirm.member)} the owner?`
            : `Remove ${confirm ? nameOf(confirm.member) : ''}?`
        }
        confirmLabel={confirm?.kind === 'transfer' ? 'Transfer ownership' : 'Remove member'}
        onClose={() => setConfirm(null)}
        onConfirm={confirmed}
      >
        <p>
          {confirm?.kind === 'transfer'
            ? 'They will have full control of the group and you will become an admin. Only they can give it back.'
            : 'Their votes will stop counting. Films they recommended stay.'}
        </p>
      </ConfirmDialog>
    </div>
  );
}
