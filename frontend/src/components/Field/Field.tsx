import { useId, type FocusEvent, type HTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';
import { lengthOf } from '../../utils/rules';
import { Icon } from '../Icon';
import './Field.css';

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur' | 'className' | 'maxLength'>;

interface FieldProps extends InputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** The visitor is done with this field for now: a good moment to check it. */
  onLeave?: () => void;
  /** What's wrong, or '' / undefined. */
  error?: string;
  hint?: ReactNode;
  /** Shows "12/300". Typing on is allowed: cutting pasted text off would lose it silently. */
  max?: number;
  /** Several lines, this many high to begin with. */
  rows?: number;
  inputRef?: Ref<HTMLInputElement>;
  /** Inside the box, on the right (e.g. "show password"). */
  children?: ReactNode;
}

/* A field with its label, hint and error, tied together for screen readers.
   When to show an error is decided by hooks/useFormErrors.ts. */
export function Field({ label, value, onChange, onLeave, error, hint, max, rows, inputRef, children, ...input }: FieldProps) {
  const generated = useId();
  const id = input.id ?? generated;
  const describedBy = [error && `${id}-error`, hint && `${id}-hint`, max && `${id}-count`].filter(Boolean).join(' ');

  function onBlur(event: FocusEvent<HTMLDivElement>) {
    const next = event.relatedTarget;
    if (event.currentTarget.contains(next)) return;
    // On the way to a button an error must not appear: it would push the
    // button away from under the mouse. (Submitting checks everything anyway.)
    if (next instanceof HTMLButtonElement) return;
    onLeave?.();
  }

  const shared = {
    ...input,
    id,
    value,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy || undefined,
  };

  return (
    <div className="field form-field" onBlur={onBlur}>
      <span>
        <label htmlFor={id}>{label}</label>
      </span>
      <div className="form-field__box">
        {rows ? (
          <textarea
            {...(shared as HTMLAttributes<HTMLTextAreaElement>)}
            rows={rows}
            onChange={(event) => onChange(event.target.value)}
          />
        ) : (
          <input ref={inputRef} type="text" {...shared} onChange={(event) => onChange(event.target.value)} />
        )}
        {children}
      </div>
      <FieldError id={`${id}-error`}>{error}</FieldError>
      {(hint || max) && (
        <div className="form-field__below">
          {hint && <small id={`${id}-hint`}>{hint}</small>}
          {max && (
            <small id={`${id}-count`} className="form-field__count">
              {lengthOf(value)}/{max}
            </small>
          )}
        </div>
      )}
    </div>
  );
}

/** An icon as well: red alone says nothing to someone who can't see red. */
export function FieldError({ id, children }: { id?: string; children?: string }) {
  if (!children) return null;
  return (
    <em id={id} className="form-field__error" role="alert">
      <Icon name="alert" />
      <span>{children}</span>
    </em>
  );
}

/* What went wrong with the form as a whole, such as the server being away. */
export function FormMessage({ message, reference }: { message: string; reference?: string }) {
  if (!message) return null;
  return (
    <div className="form-message" role="alert">
      <Icon name="alert" />
      <p>
        {message}
        {reference && <small>If you report this, mention {reference}.</small>}
      </p>
    </div>
  );
}
