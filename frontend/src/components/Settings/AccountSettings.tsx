import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { changePassword, deleteAccount, endOneSession, getSessions, logoutEverywhere, requestVerification } from '../../api/account';
import type { SessionUser } from '../../api/auth';
import { ApiError } from '../../api/client';
import { useAuth } from '../../context/authContext';
import { useFeatures } from '../../context/featuresContext';
import { useToast } from '../../context/toastContext';
import { useAsync } from '../../hooks/useAsync';
import { useFormErrors } from '../../hooks/useFormErrors';
import type { Session } from '../../types/settings';
import { atField, explainError } from '../../utils/explainError';
import * as rules from '../../utils/rules';
import { PasswordField } from '../Auth/PasswordField';
import { ConfirmDialog } from '../ConfirmDialog/ConfirmDialog';
import { ErrorState } from '../ErrorState/ErrorState';
import { FormMessage } from '../Field/Field';
import { TwoFactorSettings } from '../TwoFactor/TwoFactorSettings';

const dateFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });

export function AccountSettings({ user }: { user: SessionUser }) {
  // A new password or two-factor sign-in ends the other sessions: the list reloads.
  const [endings, setEndings] = useState(0);
  const othersEnded = () => setEndings((n) => n + 1);
  return (
    <>
      <Identity user={user} />
      <Password onChanged={othersEnded} />
      <TwoFactorSettings onEnabled={othersEnded} />
      <Devices key={endings} />
      <Danger />
    </>
  );
}

function Identity({ user }: { user: SessionUser }) {
  const { features, status, reload } = useFeatures();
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
      setError(explainError(e).message);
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
      {!user.emailVerified && status === 'error' && (
        <ErrorState message="Couldn’t check whether email is available." onRetry={reload} />
      )}
      {!user.emailVerified && status === 'success' && !features.email && (
        <p className="settings__note">Email verification isn’t available on this server.</p>
      )}
      {!user.emailVerified && status === 'success' && features.email && (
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
      <FormMessage message={error} />
    </div>
  );
}

function Password({ onChanged }: { onChanged: () => void }) {
  const { updateUser } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const { show } = useToast();
  const errors = useFormErrors({
    current: current ? '' : 'Enter your current password.',
    next: rules.newPassword(next),
    again: rules.sameAs(again, next),
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !errors.check()) return;
    setBusy(true);
    try {
      updateUser(await changePassword(current, next));
      setCurrent('');
      setNext('');
      setAgain('');
      errors.reset(); // the emptied fields aren't mistakes
      show({ kind: 'success', text: 'Password changed. Your other devices have been signed out.' });
      onChanged();
    } catch (e) {
      errors.fail(
        e,
        e instanceof ApiError && e.code === 'wrong_password'
          ? atField('current', 'That password isn’t right.')
          : explainError(e, {
              current_password: { field: 'current', text: 'That password isn’t right.' },
              new_password: { field: 'next', text: rules.PASSWORD_RULE },
            }),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card-panel settings__form" ref={errors.form} onSubmit={submit} noValidate>
      <h3 className="settings__heading">Change password</h3>
      <PasswordField
        label="Current password"
        value={current}
        onChange={(value) => {
          setCurrent(value);
          errors.changed('current');
        }}
        autoComplete="current-password"
        error={errors.errorOf('current')}
      />
      <PasswordField
        label="New password"
        value={next}
        onChange={(value) => {
          setNext(value);
          errors.changed('next');
        }}
        onLeave={() => errors.leave('next', next)}
        autoComplete="new-password"
        hint="At least 8 characters."
        error={errors.errorOf('next')}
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
