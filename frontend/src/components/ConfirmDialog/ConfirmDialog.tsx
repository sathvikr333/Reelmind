import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError } from '../../api/client';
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
  const errorId = useId();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (askPassword && !password) {
      setError('Enter your password.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onConfirm(password);
      onClose();
    } catch (e) {
      setError(e instanceof ApiError && typeof e.detail === 'string' ? e.detail : 'That didn’t work. Please try again.');
      setBusy(false);
    }
  }

  return (
    <form className="confirm" onSubmit={submit} noValidate>
      <h2 className="confirm__title">{title}</h2>
      <div className="confirm__text" id={textId}>{children}</div>
      {askPassword && (
        <label className="field">
          <span>Your password</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            autoFocus
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
          />
        </label>
      )}
      {error && (
        <p className="form-error" role="alert" id={errorId}>
          {error}
        </p>
      )}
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
