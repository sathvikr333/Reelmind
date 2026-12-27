import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { requestPasswordReset, resetPassword } from '../api/account';
import { ApiError, refreshSession, SESSION_HINT } from '../api/client';
import { getFeatures } from '../api/settings';
import { useLinkToken } from '../components/Auth/linkToken';
import { PasswordField } from '../components/Auth/PasswordField';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { WakingNotice } from '../components/ErrorState/WakingNotice';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { useAuth } from '../context/authContext';
import { useAsync } from '../hooks/useAsync';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import '../components/Auth/Auth.css';
import '../components/Auth/LinkPages.css';

const sentence = (e: unknown, otherwise: string) =>
  e instanceof ApiError && typeof e.detail === 'string' ? e.detail : otherwise;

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
  const features = useAsync(getFeatures, []);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const ready = features.status === 'success';
  useEffect(() => {
    if (ready && focusField) field.current?.focus();
  }, [ready, focusField]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError('Enter a valid email address.');
    setError('');
    setBusy(true);
    try {
      await requestPasswordReset(email.trim());
      setSent(true);
    } catch (e) {
      setError(sentence(e, 'Couldn’t send the request. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  if (features.status === 'loading') {
    return (
      <div className="card-panel">
        <p>Loading…</p>
        <WakingNotice />
      </div>
    );
  }
  if (features.status === 'error') return <ErrorState message="Couldn’t reach the server." onRetry={features.reload} />;
  if (!features.data.email) {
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
    <form className="card-panel" onSubmit={submit} noValidate>
      <label className="field">
        <span>Your account’s email address</span>
        <input
          ref={field}
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'reset-email-error' : undefined}
        />
      </label>
      {error && (
        <p className="form-error" id="reset-email-error" role="alert">
          {error}
        </p>
      )}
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
  // `field` says which input the message belongs to; none = the whole form.
  const [problem, setProblem] = useState<{ field?: 'password' | 'again'; message: string }>({ message: '' });
  const [expired, setExpired] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (password.length < 8 || password.length > 128) {
      return setProblem({ field: 'password', message: 'Use between 8 and 128 characters.' });
    }
    if (password !== again) return setProblem({ field: 'again', message: 'The two passwords don’t match.' });
    setProblem({ message: '' });
    setBusy(true);
    try {
      await resetPassword(token, password);
      setDone(true);
      // Every session of that account just ended: find out if this was one.
      if (localStorage.getItem(SESSION_HINT)) void refreshSession();
    } catch (e) {
      setExpired(e instanceof ApiError && e.code === 'bad_link');
      setProblem({ message: sentence(e, 'Couldn’t change the password. Please try again.') });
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
    <form className="card-panel link-page__form" onSubmit={submit} noValidate>
      <PasswordField
        label="New password"
        value={password}
        onChange={setPassword}
        autoComplete="new-password"
        hint="At least 8 characters."
        error={problem.field === 'password' ? problem.message : undefined}
      />
      <PasswordField
        label="New password again"
        value={again}
        onChange={setAgain}
        autoComplete="new-password"
        error={problem.field === 'again' ? problem.message : undefined}
      />
      {!problem.field && problem.message && (
        <p className="form-error" role="alert">
          {problem.message}
        </p>
      )}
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
