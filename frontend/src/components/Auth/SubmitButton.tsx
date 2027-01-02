import { Icon } from '../Icon';

export type SubmitStatus = 'idle' | 'loading' | 'success';

/* The submit button of the sign-in dialog: a spinner while busy, then a tick.
   aria-disabled, not disabled: it keeps the keyboard focus if it fails. */
export function SubmitButton({ status, children }: { status: SubmitStatus; children: string }) {
  return (
    <button type="submit" className="btn btn--primary auth__submit" aria-disabled={status !== 'idle' || undefined}>
      {status === 'loading' && (
        <>
          <span className="spinner" aria-hidden="true" /> Please wait…
        </>
      )}
      {status === 'success' && (
        <>
          <Icon name="check" /> Done
        </>
      )}
      {status === 'idle' && children}
    </button>
  );
}
