import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { finishSignOut, logout, toSessionUser, type SessionUser } from '../api/auth';
import { endSession, getSessionUserId, onSession, refreshSession, SESSION_HINT } from '../api/client';
import { onTabMessage } from '../api/tabs';
import { AuthDialog } from '../components/Auth/AuthDialog';
import { AuthContext, type AuthMode, type AuthValue } from './authContext';
import { FeaturesProvider } from './FeaturesProvider';
import './AuthProvider.css';
import { storage } from '../utils/storage';

// Waits between the (at most three) attempts to restore a session.
const BACKOFF_MS = [1000, 3000];

const sameUser = (a: SessionUser, b: SessionUser) => (Object.keys(b) as (keyof SessionUser)[]).every((k) => a[k] === b[k]);
const hasHint = () => storage.get(SESSION_HINT) !== null;

/*
  Holds "who is signed in" and whether the login/sign-up dialog is open.
  Any component can open the dialog with `openAuth('login')`.

  The user lives in memory only. On start we ask the server (the httpOnly
  refresh cookie does the proving), so a reload keeps you signed in without
  this code ever storing a token or a password. If the server can't be
  reached that is NOT a sign-out: we say "reconnecting" and try again.
*/
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [checking, setChecking] = useState(hasHint);
  const [reconnecting, setReconnecting] = useState(false);
  const [mode, setMode] = useState<AuthMode | null>(null);
  const reconnectingRef = useRef(false);
  const cancelRef = useRef<() => void>(() => {});

  const setLost = useCallback((lost: boolean) => {
    reconnectingRef.current = lost;
    setReconnecting(lost);
  }, []);

  /** One bounded round of attempts; starting a new one cancels the old. */
  const connect = useCallback(() => {
    cancelRef.current();
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    cancelRef.current = () => {
      cancelled = true;
      clearTimeout(timer);
    };
    const attempt = async (n: number) => {
      const result = await refreshSession(); // the outcome arrives through onSession
      if (cancelled) return;
      if (result.status === 'unavailable' && n < BACKOFF_MS.length) {
        timer = setTimeout(() => void attempt(n + 1), BACKOFF_MS[n]);
      } else {
        setChecking(false);
      }
    };
    void attempt(0);
  }, []);

  useEffect(() => {
    // The old pretend login kept the user in localStorage: remove it.
    storage.remove('reelmind.user');

    const stopSession = onSession((event) => {
      if (event.type === 'unavailable') {
        setLost(true);
        return;
      }
      setLost(false);
      if (event.type === 'expired') {
        setUser(null);
        return;
      }
      const next = toSessionUser(event.session.user);
      setUser((prev) => (prev && sameUser(prev, next) ? prev : next));
    });

    const stopTabs = onTabMessage((message) => {
      if (message.type === 'signed-in' && message.userId === getSessionUserId()) return;
      // Drop this tab's token first: nothing more may be written under it.
      cancelRef.current();
      endSession();
      setUser(null);
      setLost(false);
      setChecking(message.type === 'signed-in');
      if (message.type === 'signed-in') connect();
    });

    const recover = () => {
      if (document.visibilityState === 'hidden') return;
      void finishSignOut();
      if (reconnectingRef.current) connect();
    };
    window.addEventListener('online', recover);
    document.addEventListener('visibilitychange', recover);

    void finishSignOut();
    if (hasHint()) connect();

    return () => {
      cancelRef.current();
      stopSession();
      stopTabs();
      window.removeEventListener('online', recover);
      document.removeEventListener('visibilitychange', recover);
    };
  }, [connect, setLost]);

  const value = useMemo<AuthValue>(
    () => ({
      user,
      checking,
      reconnecting,
      retrySession: connect,
      mode,
      openAuth: setMode,
      closeAuth: () => setMode(null),
      setMode,
      signIn: (next) => {
        cancelRef.current();
        setUser(next);
        setChecking(false);
        setLost(false);
        setMode(null);
      },
      signOut: () => {
        cancelRef.current();
        setUser(null);
        setLost(false);
        void logout();
      },
      updateUser: (changes) => setUser((prev) => prev && { ...prev, ...changes }),
    }),
    [user, checking, reconnecting, mode, connect, setLost],
  );

  return (
    <AuthContext.Provider value={value}>
      <FeaturesProvider>
        {children}
        <AuthDialog open={mode !== null} onClose={value.closeAuth} />
      </FeaturesProvider>
      {reconnecting && (
        <div className="reconnecting" role="status">
          <span>Reconnecting to your account…</span>
          <button type="button" className="btn btn--link" onClick={connect}>
            Retry now
          </button>
        </div>
      )}
    </AuthContext.Provider>
  );
}
