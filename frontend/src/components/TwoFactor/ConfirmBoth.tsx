import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useFormErrors } from '../../hooks/useFormErrors';
import * as rules from '../../utils/rules';
import { PasswordField } from '../Auth/PasswordField';
import { Field, FormMessage } from '../Field/Field';
import { explainTwoFactor, type TwoFactorField } from './explain';

interface ConfirmBothProps {
  text: string;
  button: string;
  /** A rejection is shown in the form. */
  onConfirm: (password: string, code: string) => Promise<void>;
}

/* Password and code: a borrowed laptop that is still signed in isn't enough
   to change this. */
export function ConfirmBoth({ text, button, onConfirm }: ConfirmBothProps) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const errors = useFormErrors<TwoFactorField>({ password: rules.knownPassword(password), code: rules.eitherCode(code) });
  useEffect(() => first.current?.focus(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !errors.check()) return;
    setBusy(true);
    try {
      await onConfirm(password, rules.cleanCode(code));
    } catch (error) {
      errors.fail(error, explainTwoFactor(error));
      setBusy(false);
    }
  }

  return (
    <form className="two-factor__form" ref={errors.form} onSubmit={submit} noValidate>
      <p>{text}</p>
      <PasswordField
        label="Your password"
        autoComplete="current-password"
        inputRef={first}
        value={password}
        onChange={(value) => {
          setPassword(value);
          errors.changed('password');
        }}
        error={errors.errorOf('password')}
      />
      <Field
        label="Code"
        hint="The 6 digits from your authenticator app, or a recovery code."
        autoComplete="one-time-code"
        autoCapitalize="none"
        spellCheck={false}
        value={code}
        onChange={(value) => {
          setCode(value);
          errors.changed('code');
        }}
        onLeave={() => errors.leave('code', code)}
        error={errors.errorOf('code')}
      />
      <FormMessage message={errors.message} reference={errors.reference} />
      <div className="two-factor__row">
        <button type="submit" className="btn btn--primary" aria-disabled={busy || undefined}>
          {busy ? 'Working…' : button}
        </button>
      </div>
    </form>
  );
}
