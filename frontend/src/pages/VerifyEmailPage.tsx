import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { verifyEmail } from '../api/account';
import { ApiError, refreshSession, SESSION_HINT } from '../api/client';
import { useLinkToken } from '../components/Auth/linkToken';
import { WakingNotice } from '../components/ErrorState/WakingNotice';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import '../components/Auth/LinkPages.css';
import { storage } from '../utils/storage';

type Result = { status: 'done' } | { status: 'failed'; message: string; retry: boolean };

export function VerifyEmailPage() {
  useDocumentTitle('Confirm your email');
  const [token] = useLinkToken();
  const [attempt, setAttempt] = useState(0);
  const run = `${attempt}:${token}`;
  // The answer remembers which request it is for: a new link starts as "working".
  const [answer, setAnswer] = useState<{ run: string; result: Result } | null>(null);
  const state = answer?.run === run ? answer.result : null;
  // A link works once. StrictMode runs effects twice, so both runs must
  // share one request (a ref survives the pretend unmount).
  const request = useRef<{ run: string; done: Promise<void> } | null>(null);

  useEffect(() => {
    if (!token) return;
    if (request.current?.run !== run) request.current = { run, done: verifyEmail(token) };
    const finish = (result: Result) => {
      if (request.current?.run === run) setAnswer({ run, result }); // not an older link's
    };
    request.current.done.then(
      () => {
        finish({ status: 'done' });
        // Signed in here: ask the server again, so "Verified" shows everywhere.
        if (storage.get(SESSION_HINT)) void refreshSession();
      },
      (error: unknown) => {
        const badLink = error instanceof ApiError && (error.code === 'bad_link' || error.status === 422);
        finish({
          status: 'failed',
          message: badLink
            ? 'This link has expired or was already used. You can send a new one from your account settings.'
            : 'We couldn’t reach the server to confirm your email.',
          retry: !badLink,
        });
      },
    );
  }, [token, run]);

  let message = 'Confirming…';
  if (!token) {
    message = 'This link is incomplete. Open the whole link from the email, or send a new one from your account settings.';
  } else if (state?.status === 'done') message = 'Thank you, your email address is confirmed.';
  else if (state?.status === 'failed') message = state.message;

  return (
    <section className="page link-page">
      <PageHeader eyebrow="Account" title="Confirm your email" size="sm" />
      <div className="card-panel">
        {/* One status element that stays: screen readers hear its text change. */}
        <p role="status">{message}</p>
        {token && !state && <WakingNotice />}
        {state?.status === 'failed' && state.retry && (
          <button type="button" className="btn btn--primary" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        )}
        <Link to="/settings/account" className="btn btn--ghost">
          Account settings
        </Link>
      </div>
    </section>
  );
}
