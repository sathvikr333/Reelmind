/*
  Real accounts, backed by FastAPI (backend/app/routers/auth.py).

  - The password goes to the server once, over the request body, and is
    only ever stored there as an Argon2 hash.
  - The server answers with an access token (kept in memory by client.ts)
    and sets an httpOnly refresh cookie (invisible to this code).
  - After a page reload memory is empty, so AuthProvider calls
    refreshSession() to swap the cookie for a fresh access token: that's how
    "stay signed in" works.
  - Failures are thrown as they are (ApiError, or TypeError without a
    connection): utils/explainError.ts turns them into sentences.
*/
import {
  API_URL,
  apiRequest,
  endSession,
  SESSION_HINT,
  startSession,
  withRefreshLock,
  type AuthResponse,
} from './client';
import { announce } from './tabs';
import { storage } from '../utils/storage';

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
function exchange<T>(path: string, body: object): Promise<T> {
  return withRefreshLock(async () => {
    const answer = await apiRequest<T | AuthResponse>(path, { method: 'POST', body });
    // The new cookie replaced the old one. Forgotten while still holding the
    // lock, so a waiting finishSignOut() can't end this new session.
    if ('access_token' in (answer as object)) storage.remove(SIGN_OUT_PENDING);
    return answer as T;
  });
}

function begin(session: AuthResponse): SessionUser {
  startSession(session.access_token, session.user.id);
  storage.set(SESSION_HINT, '1');
  announce({ type: 'signed-in', userId: session.user.id });
  return toSessionUser(session.user);
}

/** For requests that answer with a new session. `answer` is all the server said. */
export async function startAt<T extends AuthResponse>(path: string, body: object) {
  const answer = await exchange<T>(path, body);
  return { user: begin(answer), answer };
}

/** Signed in, or the password was right and a two-factor code is needed too.
    The ticket proves the first step: keep it in memory only. */
export type SignIn = { user: SessionUser } | { ticket: string };

export async function login(email: string, password: string): Promise<SignIn> {
  const answer = await exchange<AuthResponse | { two_factor_required: true; ticket: string }>('/auth/login', {
    email,
    password,
  });
  return 'two_factor_required' in answer ? { ticket: answer.ticket } : { user: begin(answer) };
}

/** `code`: from the authenticator app, or a recovery code. */
export const loginWithCode = async (ticket: string, code: string): Promise<SessionUser> =>
  (await startAt('/auth/login/two-factor', { ticket, code })).user;

export const register = async (username: string, email: string, password: string): Promise<SessionUser> =>
  (await startAt('/auth/register', { username, email, password })).user;

export async function logout(): Promise<void> {
  endSession(); // forget the token right away, even if the request fails
  storage.remove(SESSION_HINT);
  storage.set(SIGN_OUT_PENDING, '1');
  announce({ type: 'signed-out' });
  await finishSignOut();
}

/** Tell the server about a sign-out it hasn't confirmed. Does nothing if
    there is none; tried again on the next start and when back online. */
export async function finishSignOut(): Promise<void> {
  if (storage.get(SIGN_OUT_PENDING) === null) return;
  try {
    await withRefreshLock(async () => {
      // Someone may have signed in again while we waited for the lock.
      if (storage.get(SIGN_OUT_PENDING) === null) return;
      await apiRequest<void>('/auth/logout', { method: 'POST', keepalive: true });
      storage.remove(SIGN_OUT_PENDING);
    });
  } catch {
    // Unreachable: signed out here already, and the note stays for later.
  }
}
