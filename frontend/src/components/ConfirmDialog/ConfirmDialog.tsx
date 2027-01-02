import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError } from '../../api/client';
import { useFormErrors } from '../../hooks/useFormErrors';
import { atField, explainError } from '../../utils/explainError';
import { knownPassword } from '../../utils/rules';
import { PasswordField } from '../Auth/PasswordField';
import { FormMessage } from '../Field/Field';
import { Modal } from '../Modal/Modal';
import './ConfirmDialog.css';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  /** What will happen, and whether it can be undone. */
  children: ReactNode;
  /** The button says what it does: "Delete group", not "OK". */
  confirmLabel: string;
  /** Ask for the password too; it is passed to onConfirm. */
  askPassword?: boolean;
  /** Closes by itself when this resolves; a rejection is shown and it stays open. */
  onConfirm: (password: string) => Promise<void>;
  onClose: () => void;
}

/* "Are you sure?" for actions that remove something. */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const textId = useId();
  return (
    <Modal open={props.open} onClose={props.onClose} label={props.title} describedBy={textId} size="narrow">
      {/* A fresh form each time it opens: no old password or error. */}
      {props.open && <ConfirmForm {...props} textId={textId} />}
    </Modal>
  );
}

function ConfirmForm({ title, children, confirmLabel, askPassword, onConfirm, onClose, textId }: ConfirmDialogProps & { textId: string }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors({ password: askPassword ? knownPassword(password) : '' });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !errors.check()) return;
    setBusy(true);
    try {
      await onConfirm(password);
      onClose();
    } catch (e) {
      const wrongPassword = askPassword && e instanceof ApiError && e.code === 'wrong_password';
      errors.fail(e, wrongPassword ? atField('password', 'That password isn’t right.') : explainError(e));
      setBusy(false);
    }
  }

  return (
    <form className="confirm" ref={errors.form} onSubmit={submit} noValidate>
      <h2 className="confirm__title">{title}</h2>
      <div className="confirm__text" id={textId}>{children}</div>
      {askPassword && (
        <PasswordField
          label="Your password"
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(value) => {
            setPassword(value);
            errors.changed('password');
          }}
          error={errors.errorOf('password')}
        />
      )}
      <FormMessage message={errors.message} reference={errors.reference} />
      <div className="confirm__actions">
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn--primary" aria-disabled={busy || undefined}>
          {busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </form>
  );
}
