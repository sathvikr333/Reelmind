import { createContext, useContext } from 'react';
import type { SessionUser } from '../api/auth';

export type AuthMode = 'login' | 'signup';

export interface AuthValue {
  /** The signed-in user, or null for a guest. */
  user: SessionUser | null;
  /** True while the first "am I still signed in?" check runs on page load. */
  checking: boolean;
  /** Which form the dialog shows, or null when it is closed. */
  mode: AuthMode | null;
  openAuth: (mode: AuthMode) => void;
  closeAuth: () => void;
  setMode: (mode: AuthMode) => void;
  signIn: (user: SessionUser) => void;
  signOut: () => void;
}

export const AuthContext = createContext<AuthValue | null>(null);

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}
