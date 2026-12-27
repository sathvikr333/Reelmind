import type { ReactNode } from 'react';
import type { SessionUser } from '../../api/auth';
import { useAuth } from '../../context/authContext';
import { WakingNotice } from '../ErrorState/WakingNotice';
import { PageHeader } from '../PageHeader/PageHeader';
import './shared.css';

interface MemberOnlyProps {
  eyebrow: string;
  title: string;
  /** What signing in gets you, shown to guests. */
  invitation: string;
  children: (user: SessionUser) => ReactNode;
}

/* A page that needs an account. While the session is still being checked (or
   the server is unreachable) nobody is told to sign in: they may well be. */
export function MemberOnly({ eyebrow, title, invitation, children }: MemberOnlyProps) {
  const { user, checking, reconnecting, openAuth } = useAuth();
  if (user) return <>{children(user)}</>;

  return (
    <section className="page">
      <PageHeader eyebrow={eyebrow} title={title} />
      {checking || reconnecting ? (
        <>
          <p className="note" role="status">
            {reconnecting ? 'Reconnecting to your account…' : 'Checking your account…'}
          </p>
          <WakingNotice />
        </>
      ) : (
        <>
          <p className="note">{invitation}</p>
          <div className="sheet__actions">
            <button type="button" className="btn btn--primary" onClick={() => openAuth('login')}>
              Log in
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => openAuth('signup')}>
              Sign up
            </button>
          </div>
        </>
      )}
    </section>
  );
}
