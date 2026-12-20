import { useMemo, useState, type ReactNode } from 'react';
import type { SessionUser } from '../api/auth';
import { AuthModal } from '../components/Auth/AuthModal';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { AuthContext, type AuthMode, type AuthValue } from './authContext';

/*
  Holds "who is signed in" (a display name and email only, never a password)
  and whether the login/sign-up dialog is open. Any component can open the
  dialog with `openAuth('login')`, so the menu, the profile page and a review
  form can all offer "sign in" without owning the dialog themselves.
*/
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useLocalStorage<SessionUser | null>('reelmind.user', null);
  const [mode, setMode] = useState<AuthMode | null>(null);

  const value = useMemo<AuthValue>(
    () => ({
      user,
      mode,
      openAuth: setMode,
      closeAuth: () => setMode(null),
      setMode,
      signIn: (next) => {
        setUser(next);
        setMode(null);
      },
      signOut: () => setUser(null),
    }),
    [user, mode, setUser],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      <AuthModal />
    </AuthContext.Provider>
  );
}
