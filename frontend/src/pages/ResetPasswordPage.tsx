import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { requestPasswordReset, resetPassword } from '../api/account';
import { ApiError, refreshSession, SESSION_HINT } from '../api/client';
import { useLinkToken } from '../components/Auth/linkToken';
import { PasswordField } from '../components/Auth/PasswordField';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { WakingNotice } from '../components/ErrorState/WakingNotice';
import { Field, FormMessage } from '../components/Field/Field';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { useAuth } from '../context/authContext';
import { useFeatures } from '../context/featuresContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFormErrors } from '../hooks/useFormErrors';
import { explainError } from '../utils/explainError';
import * as rules from '../utils/rules';
import '../components/Auth/Auth.css';
import '../components/Auth/LinkPages.css';
import { storage } from '../utils/storage';

/* With #token= (from the email): choose a new password. Without: ask for the email. */
export function ResetPasswordPage() {
  useDocumentTitle('Reset password');
  const [token, setToken] = useLinkToken();
  const [askingAgain, setAskingAgain] = useState(false);

  return (
    <section className="page link-page">
      <PageHeader eyebrow="Account" title={token ? 'Choose a new password' : 'Reset your password'} size="sm" />
      {token ? (
        // key: another link starts a clean form.
        <NewPassword
          key={token}
          token={token}
          onBadLink={() => {
            setToken(null);
            setAskingAgain(true);
          }}
        />
      ) : (
        <AskForLink focusField={askingAgain} />
      )}
    </section>
  );
}

/* The line that replaces a finished form. It takes focus, or focus would be lost. */
function Outcome({ children }: { children: string }) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => line.current?.focus(), []);
  return (
    <p ref={line} tabIndex={-1}>
      {children}
    </p>
  );
}

function AskForLink({ focusField }: { focusField: boolean }) {
  const { features, status, reload } = useFeatures();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const errors = useFormErrors({ email: rules.email(email) });
  const field = useRef<HTMLInputElement>(null);
  const ready = status === 'success';
  useEffect(() => {
    if (ready && focusField) field.current?.focus();
  }, [ready, focusField]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !errors.check()) return;
    setBusy(true);
    try {
      await requestPasswordReset(email.trim());
      setSent(true);
    } catch (e) {
      errors.fail(e, explainError(e, { email: { field: 'email', text: rules.EMAIL_RULE } }));
    } finally {
      setBusy(false);
    }
  }

  if (status === 'loading') {
    return (
      <div className="card-panel">
        <p>Loading…</p>
        <WakingNotice />
      </div>
    );
  }
  if (status === 'error') return <ErrorState message="Couldn’t reach the server." onRetry={reload} />;
  if (!features.email) {
    return (
      <div className="card-panel">
        <p>Resetting a password by email isn’t available on this server.</p>
      </div>
    );
  }
  if (sent) {
    return (
      <div className="card-panel">
        <Outcome>If that address has an account, a link is on its way. It works once, for 30 minutes.</Outcome>
      </div>
    );
  }
  return (
    <form className="card-panel" ref={errors.form} onSubmit={submit} noValidate>
      <Field
        label="Your account’s email address"
        type="email"
        autoComplete="email"
        inputRef={field}
        value={email}
        onChange={(value) => {
          setEmail(value);
          errors.changed('email');
        }}
        onLeave={() => errors.leave('email', email)}
        error={errors.errorOf('email')}
      />
      <FormMessage message={errors.message} reference={errors.reference} />
      <button type="submit" className="btn btn--primary" aria-disabled={busy || undefined}>
        {busy ? 'Sending…' : 'Send reset link'}
      </button>
    </form>
  );
}

function NewPassword({ token, onBadLink }: { token: string; onBadLink: () => void }) {
  const { openAuth } = useAuth();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);
  const [done, setDone] = useState(false);
  const errors = useFormErrors({ password: rules.newPassword(password), again: rules.sameAs(again, password) });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !errors.check()) return;
    setBusy(true);
    try {
      await resetPassword(token, password);
      setDone(true);
      // Every session of that account just ended: find out if this was one.
      if (storage.get(SESSION_HINT)) void refreshSession();
    } catch (e) {
      setExpired(e instanceof ApiError && e.code === 'bad_link');
      errors.fail(e, explainError(e, { new_password: { field: 'password', text: rules.PASSWORD_RULE } }));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="card-panel">
        <Outcome>Your password is changed and every device has been signed out.</Outcome>
        <button type="button" className="btn btn--primary" onClick={() => openAuth('login')}>
          Log in
        </button>
        <Link to="/" className="btn btn--ghost">
          Home
        </Link>
      </div>
    );
  }
  return (
    <form className="card-panel link-page__form" ref={errors.form} onSubmit={submit} noValidate>
      <PasswordField
        label="New password"
        value={password}
        onChange={(value) => {
          setPassword(value);
          errors.changed('password');
        }}
        onLeave={() => errors.leave('password', password)}
        autoComplete="new-password"
        hint="At least 8 characters."
        error={errors.errorOf('password')}
      />
      <PasswordField
        label="New password again"
        value={again}
        onChange={setAgain}
        onLeave={() => errors.leave('again', again)}
        autoComplete="new-password"
        error={errors.errorOf('again')}
      />
      <FormMessage message={errors.message} reference={errors.reference} />
      {expired ? (
        <button type="button" className="btn btn--ghost" onClick={onBadLink}>
          Ask for a new link
        </button>
      ) : (
        <button type="submit" className="btn btn--primary" aria-disabled={busy || undefined}>
          {busy ? 'Saving…' : 'Set new password'}
        </button>
      )}
    </form>
  );
}
