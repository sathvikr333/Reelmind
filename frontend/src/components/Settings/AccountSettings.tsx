import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { changePassword, deleteAccount, endOneSession, getSessions, logoutEverywhere, requestVerification } from '../../api/account';
import type { SessionUser } from '../../api/auth';
import { ApiError } from '../../api/client';
import { getFeatures } from '../../api/settings';
import { useAuth } from '../../context/authContext';
import { useAsync } from '../../hooks/useAsync';
import type { Session } from '../../types/settings';
import { PasswordField } from '../Auth/PasswordField';
import { ConfirmDialog } from '../ConfirmDialog/ConfirmDialog';
import { ErrorState } from '../ErrorState/ErrorState';

const dateFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });
const sentence = (e: unknown, otherwise: string) =>
  e instanceof ApiError && typeof e.detail === 'string' ? e.detail : otherwise;

export function AccountSettings({ user }: { user: SessionUser }) {
  // Changing the password ends the other sessions: the list reloads.
  const [passwordChanges, setPasswordChanges] = useState(0);
  return (
    <>
      <Identity user={user} />
      <Password onChanged={() => setPasswordChanges((n) => n + 1)} />
      <Devices key={passwordChanges} />
      <Danger />
    </>
  );
}

function Identity({ user }: { user: SessionUser }) {
  const features = useAsync(getFeatures, []);
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState('');
  const result = useRef<HTMLParagraphElement>(null);
  // The button goes once the email is sent: move focus to what replaced it.
  useEffect(() => {
    if (state === 'sent') result.current?.focus();
  }, [state]);

  async function send() {
    if (state !== 'idle') return;
    setState('sending');
    setError('');
    try {
      await requestVerification();
      setState('sent');
    } catch (e) {
      setError(sentence(e, 'Couldn’t send the email. Please try again.'));
      setState('idle');
    }
  }

  return (
    <div className="card-panel">
      <h3 className="settings__heading">Your details</h3>
      <dl className="settings__facts">
        <dt>Username</dt>
        <dd>{user.name}</dd>
        <dt>Email (never shown to others)</dt>
        <dd>
          {user.email} <span className="settings__badge">{user.emailVerified ? 'Verified' : 'Not verified'}</span>
        </dd>
      </dl>
      {!user.emailVerified && features.status === 'error' && (
        <ErrorState message="Couldn’t check whether email is available." onRetry={features.reload} />
      )}
      {!user.emailVerified && features.status === 'success' && !features.data.email && (
        <p className="settings__note">Email verification isn’t available on this server.</p>
      )}
      {!user.emailVerified && features.status === 'success' && features.data.email && (
        <>
          {state !== 'sent' && (
            <button
              type="button"
              className="btn btn--ghost"
              onClick={send}
              aria-disabled={state === 'sending' || undefined}
            >
              {state === 'sending' ? 'Sending…' : 'Send verification email'}
            </button>
          )}
        </>
      )}
      <p className="settings__ok" role="status" ref={result} tabIndex={-1}>
        {state === 'sent' && 'Sent. Check your inbox: the link works once, for 24 hours.'}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function Password({ onChanged }: { onChanged: () => void }) {
  const { updateUser } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  // `field` says which input the message belongs to; none = the whole form.
  const [problem, setProblem] = useState<{ field?: 'current' | 'next' | 'again'; message: string }>({ message: '' });
  const [done, setDone] = useState(false);
  const errorFor = (field: typeof problem.field) => (problem.field === field ? problem.message : undefined);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setDone(false);
    if (!current) return setProblem({ field: 'current', message: 'Enter your current password.' });
    if (next.length < 8 || next.length > 128) {
      return setProblem({ field: 'next', message: 'Use between 8 and 128 characters for the new password.' });
    }
    if (next !== again) return setProblem({ field: 'again', message: 'The two new passwords don’t match.' });
    setProblem({ message: '' });
    setBusy(true);
    try {
      updateUser(await changePassword(current, next));
      setCurrent('');
      setNext('');
      setAgain('');
      setDone(true);
      onChanged();
    } catch (e) {
      setProblem({
        field: e instanceof ApiError && e.code === 'wrong_password' ? 'current' : undefined,
        message: sentence(e, 'Couldn’t change your password. Please try again.'),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card-panel settings__form" onSubmit={submit} noValidate>
      <h3 className="settings__heading">Change password</h3>
      <PasswordField
        label="Current password"
        value={current}
        onChange={setCurrent}
        autoComplete="current-password"
        error={errorFor('current')}
      />
      <PasswordField
        label="New password"
        value={next}
        onChange={setNext}
        autoComplete="new-password"
        hint="At least 8 characters."
        error={errorFor('next')}
      />
      <PasswordField
        label="New password again"
        value={again}
        onChange={setAgain}
        autoComplete="new-password"
        error={errorFor('again')}
      />
      {!problem.field && problem.message && (
        <p className="form-error" role="alert">
          {problem.message}
        </p>
      )}
      <p className="settings__ok" role="status">
        {done && 'Password changed. Your other devices have been signed out.'}
      </p>
      <div>
        <button type="submit" className="btn btn--primary" aria-disabled={busy || undefined}>
          {busy ? 'Changing…' : 'Change password'}
        </button>
      </div>
    </form>
  );
}

function Devices() {
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const sessions = useAsync(getSessions, []);
  const [ended, setEnded] = useState<string[]>([]);
  const [ending, setEnding] = useState<Session | null>(null); // the device we're asking about
  const [message, setMessage] = useState('');
  const [confirming, setConfirming] = useState(false);
  // Two devices can share a name: then the label also says when each signed in.
  const label = (s: Session) => {
    const twin = sessions.status === 'success' && sessions.data.some((o) => o.id !== s.id && o.device === s.device);
    const when = twin ? `, signed in ${timeFormat.format(new Date(s.startedAt))}` : '';
    return `Sign out ${s.device}${s.current ? ' (this device)' : ''}${when}`;
  };
  const leave = () => {
    navigate('/');
    signOut();
  };

  async function end({ id, device, current }: Session) {
    if (current) return leave(); // signing this device out is an ordinary log out
    setMessage('');
    await endOneSession(id); // a failure is shown in the dialog
    setEnded((list) => [...list, id]);
    setMessage(`Signed out ${device}.`);
    document.getElementById('devices-title')?.focus(); // the row is about to go
  }

  return (
    <div className="card-panel">
      <h3 className="settings__heading" id="devices-title" tabIndex={-1}>
        Signed-in devices
      </h3>
      <p className="settings__note">
        A device signed out here may stay in for up to 15 minutes. “Log out everywhere” is immediate.
      </p>
      {sessions.status === 'loading' && <p className="settings__note">Loading your devices…</p>}
      {sessions.status === 'error' && <ErrorState message="Couldn’t load your devices." onRetry={sessions.reload} />}
      {sessions.status === 'success' && (
        <ul className="settings__list">
          {sessions.data
            .filter((s) => !ended.includes(s.id))
            .map((s) => (
              <li key={s.id}>
                <span className="settings__item">
                  <strong>
                    {s.device} {s.current && <span className="settings__badge">This device</span>}
                  </strong>
                  <small>
                    Signed in {dateFormat.format(new Date(s.startedAt))} · last active{' '}
                    {dateFormat.format(new Date(s.lastActiveAt))}
                  </small>
                </span>
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
                  aria-label={label(s)}
                  onClick={() => setEnding(s)}
                >
                  Sign out
                </button>
              </li>
            ))}
        </ul>
      )}
      <p className="settings__ok" role="status">
        {message}
      </p>
      <button type="button" className="btn btn--ghost" onClick={() => setConfirming(true)}>
        Log out everywhere
      </button>
      <ConfirmDialog
        open={ending !== null}
        title={ending?.current ? 'Do you really want to sign out?' : `Do you really want to sign out ${ending?.device}?`}
        confirmLabel="Sign out"
        onClose={() => setEnding(null)}
        onConfirm={async () => {
          if (ending) await end(ending);
        }}
      >
        <p>
          {ending?.current
            ? 'You’ll need your email and password to sign in again.'
            : 'That device will need the email and password to sign in again.'}
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirming}
        title="Log out everywhere?"
        confirmLabel="Log out everywhere"
        onClose={() => setConfirming(false)}
        onConfirm={async () => {
          await logoutEverywhere();
          leave();
        }}
      >
        <p>Every device is signed out at once, this one included.</p>
      </ConfirmDialog>
    </div>
  );
}

function Danger() {
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);

  return (
    <div className="card-panel settings__danger">
      <h3 className="settings__heading">Delete account</h3>
      <p className="settings__note">Removes your account and what belongs to it, for good.</p>
      <button type="button" className="btn btn--ghost" onClick={() => setConfirming(true)}>
        Delete my account
      </button>
      <ConfirmDialog
        open={confirming}
        title="Delete your account?"
        confirmLabel="Delete for good"
        askPassword
        onClose={() => setConfirming(false)}
        onConfirm={async (password) => {
          await deleteAccount(password);
          navigate('/');
          signOut();
        }}
      >
        <p>
          This deletes your profile and picture, ratings, reviews, diary, watchlist, likes, connections, blocks and
          notifications. It can’t be undone.
        </p>
        <p>
          Groups you own pass to another member, or are deleted if there is nobody else. Films you recommended in a
          group stay there, with any note you wrote, without your name.
        </p>
      </ConfirmDialog>
    </div>
  );
}
