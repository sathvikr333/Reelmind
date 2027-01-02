import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { createGroup, type GroupFields as Fields } from '../../api/groups';
import { Modal } from '../Modal/Modal';
import { useFormErrors } from '../../hooks/useFormErrors';
import { explainError } from '../../utils/explainError';
import { FormMessage } from '../Field/Field';
import { GroupFields } from './GroupFields';
import { GROUP_FIELDS, groupMistakes } from './groupRules';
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
  const errors = useFormErrors(groupMistakes(fields));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !errors.check()) return;
    const name = fields.name.trim();
    setBusy(true);
    try {
      const group = await createGroup({ ...fields, name, description: fields.description.trim() });
      navigate(`/groups/${group.id}`);
    } catch (e) {
      errors.fail(e, explainError(e, GROUP_FIELDS));
      setBusy(false);
    }
  }

  return (
    <form className="sheet" ref={errors.form} onSubmit={submit} noValidate>
      <h2 className="sheet__title">Create a group</h2>
      <GroupFields value={fields} onChange={setFields} errors={errors} />
      <FormMessage message={errors.message} reference={errors.reference} />
      <div className="sheet__actions">
        <button type="submit" className="btn btn--primary" aria-disabled={busy || undefined}>
          {busy ? 'Creating…' : 'Create group'}
        </button>
      </div>
    </form>
  );
}
