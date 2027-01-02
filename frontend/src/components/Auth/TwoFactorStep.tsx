import { useEffect, useRef, useState, type FormEvent } from 'react';
import { loginWithCode, type SessionUser } from '../../api/auth';
import { ApiError } from '../../api/client';
import { useFormErrors } from '../../hooks/useFormErrors';
import { atField, explainError } from '../../utils/explainError';
import * as rules from '../../utils/rules';
import { Field, FormMessage } from '../Field/Field';
import { SubmitButton, type SubmitStatus } from './SubmitButton';

interface TwoFactorStepProps {
  ticket: string;
  onSuccess: (user: SessionUser) => void;
  /** Back to email and password, with the reason if it wasn't their choice. */
  onRestart: (why: string) => void;
}

/* The second step of signing in: a code from the authenticator app, which
   sends itself once it has six digits, or a recovery code. */
export function TwoFactorStep({ ticket, onSuccess, onRestart }: TwoFactorStepProps) {
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState('');
  const [status, setStatus] = useState<SubmitStatus>('idle');
  const input = useRef<HTMLInputElement>(null);
  const errors = useFormErrors({ code: recovery ? rules.recoveryCode(code) : rules.appCode(code) });

  useEffect(() => input.current?.focus(), [recovery]);

  async function send(value: string) {
    errors.reset();
    setStatus('loading');
    try {
      const user = await loginWithCode(ticket, rules.cleanCode(value));
      setStatus('success');
      setTimeout(() => onSuccess(user), 700);
    } catch (error) {
      const reason = error instanceof ApiError ? error.code : undefined;
      if (reason === 'sign_in_again') return onRestart('That took too long. Please log in again.');
      const wrong = recovery
        ? 'That code isn’t right. Each recovery code works only once.'
        : 'That code isn’t right. Wait for the next one in your app and try that.';
      errors.fail(error, reason === 'wrong_code' ? atField('code', wrong) : explainError(error));
      setStatus('idle');
      input.current?.select(); // the next code replaces this one
    }
  }

  function change(value: string) {
    // Not while one is being checked: the answer would be about another code.
    if (status !== 'idle') return;
    setCode(value);
    errors.changed('code');
    if (!recovery && rules.isAppCode(value)) void send(value);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (status === 'idle' && errors.check()) void send(code);
  }

  return (
    <form className="auth-form" ref={errors.form} onSubmit={submit} noValidate>
      <FormMessage message={errors.message} reference={errors.reference} />
      <Field
        // key: another kind of code starts empty, also for password managers.
        key={recovery ? 'recovery' : 'app'}
        label={recovery ? 'Recovery code' : 'Code from your authenticator app'}
        hint={
          recovery
            ? 'One of the codes you saved when you switched two-factor sign-in on.'
            : 'Open the app and enter the 6 digits it shows for ReelMind.'
        }
        inputMode={recovery ? 'text' : 'numeric'}
        autoComplete={recovery ? 'off' : 'one-time-code'}
        autoCapitalize={recovery ? 'characters' : 'none'}
        spellCheck={false}
        inputRef={input}
        value={code}
        onChange={change}
        onLeave={() => errors.leave('code', code)}
        error={errors.errorOf('code')}
      />
      <SubmitButton status={status}>Continue</SubmitButton>
      <div className="auth__other">
        <button
          type="button"
          className="btn btn--link"
          onClick={() => {
            if (status !== 'idle') return;
            setRecovery((r) => !r);
            setCode('');
            errors.reset();
          }}
        >
          {recovery ? 'Use the authenticator app instead' : 'Use a recovery code instead'}
        </button>
        <button type="button" className="btn btn--link" onClick={() => status === 'idle' && onRestart('')}>
          Back to the start
        </button>
      </div>
    </form>
  );
}
