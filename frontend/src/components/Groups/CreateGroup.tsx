import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { createGroup, type GroupFields as Fields } from '../../api/groups';
import { Modal } from '../Modal/Modal';
import { errorText } from './errorText';
import { GroupFields } from './GroupFields';
import './Groups.css';
import './shared.css';

export function CreateGroupDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} label="Create a group" size="narrow">
      {open && <CreateForm />}
    </Modal>
  );
}

const EMPTY: Fields = { name: '', description: '', visibility: 'private', coverMovieId: null };

function CreateForm() {
  const navigate = useNavigate();
  const [fields, setFields] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [nameError, setNameError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const name = fields.name.trim();
    if (!name) {
      setNameError('Give the group a name.');
      (event.currentTarget as HTMLFormElement).querySelector<HTMLInputElement>('input[type="text"]')?.focus();
      return;
    }
    setBusy(true);
    setError('');
    try {
      const group = await createGroup({ ...fields, name, description: fields.description.trim() });
      navigate(`/groups/${group.id}`);
    } catch (e) {
      setError(errorText(e, 'Could not create the group. Please try again.'));
      setBusy(false);
    }
  }

  return (
    <form className="sheet" onSubmit={submit} noValidate>
      <h2 className="sheet__title">Create a group</h2>
      <GroupFields value={fields} onChange={setFields} nameError={nameError} />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="sheet__actions">
        <button type="submit" className="btn btn--primary" aria-disabled={busy || undefined}>
          {busy ? 'Creating…' : 'Create group'}
        </button>
      </div>
    </form>
  );
}
