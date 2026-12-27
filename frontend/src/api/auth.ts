/*
  Real accounts, backed by FastAPI (backend/app/routers/auth.py).

  - The password goes to the server once, over the request body, and is
    only ever stored there as an Argon2 hash.
  - The server answers with an access token (kept in memory by client.ts)
    and sets an httpOnly refresh cookie (invisible to this code).
  - After a page reload memory is empty, so AuthProvider calls
    refreshSession() to swap the cookie for a fresh access token: that's how
    "stay signed in" works.
*/
import {
  API_URL,
  ApiError,
  apiRequest,
  endSession,
  SESSION_HINT,
  startSession,
  withRefreshLock,
  type AuthResponse,
} from './client';
import { announce } from './tabs';

// "The server has not confirmed the last sign-out yet." The session cookie is
// invisible to this code, so only the server can really end it. If it can't be
// reached, we remember to ask again: otherwise the next person at this
// computer would still have a working session in the browser.
const SIGN_OUT_PENDING = 'reelmind.signOutPending';

export interface SessionUser {
  id: number;
  name: string; // the username, shown in the menu
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
  emailVerified: boolean;
}

/** A failure with a message meant for the person at the keyboard. */
export class AuthError extends Error {}

export function toSessionUser(user: AuthResponse['user']): SessionUser {
  return {
    id: user.id,
    name: user.username,
    email: user.email,
    displayName: user.display_name ?? null,
    avatarUrl: user.avatar_url ? API_URL + user.avatar_url : null,
    emailVerified: user.email_verified ?? false,
  };
}

/** Sign-in, sign-up and a new password all change the cookie, so they wait for any refresh. */
export async function startAt(path: string, body: object): Promise<SessionUser> {
  const session = await withRefreshLock(async () => {
    const answer = await apiRequest<AuthResponse>(path, { method: 'POST', body });
    // The new cookie replaced the old one. Forgotten while still holding the
    // lock, so a waiting finishSignOut() can't end this new session.
    localStorage.removeItem(SIGN_OUT_PENDING);
    return answer;
  });
  startSession(session.access_token, session.user.id);
  localStorage.setItem(SESSION_HINT, '1');
  announce({ type: 'signed-in', userId: session.user.id });
  return toSessionUser(session.user);
}

/** Turn server errors into sentences for the form; rethrow anything else. */
function asAuthError(error: unknown): never {
  if (error instanceof ApiError) {
    if (typeof error.detail === 'string' && (error.status === 401 || error.status === 409 || error.status === 429)) {
      throw new AuthError(error.detail); // "Incorrect email or password.", "That username is taken.", "Too many attempts..."
    }
    if (error.status === 422) {
      throw new AuthError(typeof error.detail === 'string' ? error.detail : 'Please check the details and try again.');
    }
    if (error.code === 'timeout') throw new AuthError('The server is taking too long. Please try again.');
  }
  if (error instanceof TypeError) throw new AuthError('Can’t reach the server. Is the backend running?');
  throw error;
}

export async function login(email: string, password: string): Promise<SessionUser> {
  try {
    return await startAt('/auth/login', { email, password });
  } catch (error) {
    asAuthError(error);
  }
}

export async function register(username: string, email: string, password: string): Promise<SessionUser> {
  try {
    return await startAt('/auth/register', { username: username.trim(), email, password });
  } catch (error) {
    asAuthError(error);
  }
}

export async function logout(): Promise<void> {
  endSession(); // forget the token right away, even if the request fails
  localStorage.removeItem(SESSION_HINT);
  localStorage.setItem(SIGN_OUT_PENDING, '1');
  announce({ type: 'signed-out' });
  await finishSignOut();
}

/** Tell the server about a sign-out it hasn't confirmed. Does nothing if
    there is none; tried again on the next start and when back online. */
export async function finishSignOut(): Promise<void> {
  if (localStorage.getItem(SIGN_OUT_PENDING) === null) return;
  try {
    await withRefreshLock(async () => {
      // Someone may have signed in again while we waited for the lock.
      if (localStorage.getItem(SIGN_OUT_PENDING) === null) return;
      await apiRequest<void>('/auth/logout', { method: 'POST', keepalive: true });
      localStorage.removeItem(SIGN_OUT_PENDING);
    });
  } catch {
    // Unreachable: signed out here already, and the note stays for later.
  }
}
