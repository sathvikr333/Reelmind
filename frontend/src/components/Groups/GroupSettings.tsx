import { useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { deleteGroup, editGroup, type GroupFields as Fields } from '../../api/groups';
import type { Group } from '../../types/social';
import { ConfirmDialog } from '../ConfirmDialog/ConfirmDialog';
import { errorText } from './errorText';
import { GroupFields } from './GroupFields';

const fieldsOf = (group: Group): Fields => ({
  name: group.name,
  description: group.description ?? '',
  visibility: group.visibility,
  coverMovieId: group.coverMovieId,
});

/** Only what differs, so an admin never sends the owner-only "visibility". */
function changes(before: Fields, after: Fields): Partial<Fields> {
  return Object.fromEntries(
    Object.entries(after).filter(([key, value]) => before[key as keyof Fields] !== value),
  ) as Partial<Fields>;
}

export function GroupSettings({ group, onChange }: { group: Group; onChange: (group: Group) => void }) {
  const navigate = useNavigate();
  const [fields, setFields] = useState(() => fieldsOf(group));
  const [busy, setBusy] = useState(false);
  const saving = useRef(false); // a second submit can arrive before "busy" renders
  const [nameError, setNameError] = useState('');
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  const [deleting, setDeleting] = useState(false);
  const isOwner = group.myRole === 'owner';

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving.current) return;
    const form = event.currentTarget as HTMLFormElement;
    setSaid('');
    setError('');
    const next = { ...fields, name: fields.name.trim(), description: fields.description.trim() };
    if (!next.name) {
      setNameError('Give the group a name.');
      form.querySelector<HTMLInputElement>('input[type="text"]')?.focus();
      return;
    }
    const changed = changes(fieldsOf(group), next);
    if (Object.keys(changed).length === 0) {
      setSaid('Nothing to save.');
      return;
    }
    saving.current = true;
    setBusy(true);
    try {
      const saved = await editGroup(group.id, changed);
      onChange(saved);
      // Anything typed while this was saving stays in the form.
      setFields((now) => (now === fields ? fieldsOf(saved) : now));
      setSaid('Saved.');
    } catch (e) {
      setError(errorText(e, 'Could not save. Please try again.'));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="group-settings">
      <form className="card-panel group-settings__form" onSubmit={save} noValidate>
        <h2 className="group-section__title">Group settings</h2>
        <GroupFields value={fields} onChange={setFields} canChangeVisibility={isOwner} coverPath={group.coverPath} nameError={nameError} />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="sheet__actions">
          <button type="submit" className="btn btn--primary" aria-disabled={busy || undefined}>
            {busy ? 'Saving…' : 'Save changes'}
          </button>
          <p role="status" className="group-settings__said">
            {said}
          </p>
        </div>
      </form>
      {isOwner && (
        <section className="card-panel">
          <h2 className="group-section__title">Delete group</h2>
          <p className="note">Its films, votes and activity go with it. This can’t be undone.</p>
          <button type="button" className="btn btn--ghost" onClick={() => setDeleting(true)}>
            Delete group
          </button>
        </section>
      )}
      <ConfirmDialog
        open={deleting}
        title={`Delete ${group.name}?`}
        confirmLabel="Delete for everyone"
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          await deleteGroup(group.id);
          navigate('/groups');
        }}
      >
        <p>Every member loses it, with its films, votes and activity. This can’t be undone.</p>
      </ConfirmDialog>
    </div>
  );
}
