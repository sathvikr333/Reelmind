import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { logout, restoreSession, type SessionUser } from '../api/auth';
import { onSessionExpired } from '../api/client';
import { AuthModal } from '../components/Auth/AuthModal';
import { AuthContext, type AuthMode, type AuthValue } from './authContext';

/*
  Holds "who is signed in" and whether the login/sign-up dialog is open.
  Any component can open the dialog with `openAuth('login')`.

  The user lives in memory only. On start we ask the server (restoreSession
  uses the httpOnly refresh cookie), so a reload keeps you signed in without
  this code ever storing a token or a password.
*/
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [mode, setMode] = useState<AuthMode | null>(null);

  useEffect(() => {
    // The old pretend login kept the user in localStorage: remove it.
    localStorage.removeItem('reelmind.user');

    let active = true;
    restoreSession()
      .then((restored) => active && setUser(restored))
      .finally(() => active && setChecking(false));
    // If a session is revoked elsewhere (logout everywhere, reuse detected),
    // the next failed refresh signs this tab out too.
    const stop = onSessionExpired(() => setUser(null));
    return () => {
      active = false;
      stop();
    };
  }, []);

  const value = useMemo<AuthValue>(
    () => ({
      user,
      checking,
      mode,
      openAuth: setMode,
      closeAuth: () => setMode(null),
      setMode,
      signIn: (next) => {
        setUser(next);
        setMode(null);
      },
      signOut: () => {
        setUser(null);
        void logout();
      },
    }),
    [user, checking, mode],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      <AuthModal />
    </AuthContext.Provider>
  );
}
