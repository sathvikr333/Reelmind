import { useState, type Ref } from 'react';
import { Field } from '../Field/Field';
import { Icon } from '../Icon';

interface PasswordFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onLeave?: () => void;
  error?: string;
  autoComplete: 'current-password' | 'new-password';
  hint?: string;
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
}

/* A password input with a show/hide button. Type "password" hides the text. */
export function PasswordField({ label, ...field }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <Field label={label} {...field} type={visible ? 'text' : 'password'} autoCapitalize="none" spellCheck={false}>
      <button
        type="button"
        className="form-field__toggle"
        onClick={() => setVisible((v) => !v)}
        aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
      >
        <Icon name={visible ? 'eye-off' : 'eye'} />
      </button>
    </Field>
  );
}
