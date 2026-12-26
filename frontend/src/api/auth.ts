/*
  Real accounts, backed by FastAPI (backend/app/routers/auth.py).

  - The password goes to the server once, over the request body, and is
    only ever stored there as an Argon2 hash.
  - The server answers with an access token (kept in memory by client.ts)
    and sets an httpOnly refresh cookie (invisible to this code).
  - After a page reload memory is empty, so restoreSession() uses the cookie
    to get a fresh access token: that's how "stay signed in" works.
*/
import { ApiError, apiRequest, refreshSession, setAccessToken, type AuthResponse } from './client';

export interface SessionUser {
  id: number;
  name: string; // the username, shown in the menu
  email: string;
}

/** A failure with a message meant for the person at the keyboard. */
export class AuthError extends Error {}

// Not a secret, just a hint: "this browser has a session cookie, try to
// restore it". Guests skip the refresh call (and its expected 401) entirely.
const SESSION_HINT = 'reelmind.hasSession';

function toSessionUser(body: AuthResponse): SessionUser {
  setAccessToken(body.access_token);
  localStorage.setItem(SESSION_HINT, '1');
  return { id: body.user.id, name: body.user.username, email: body.user.email };
}

/** Turn server errors into sentences for the form; rethrow anything else. */
function asAuthError(error: unknown): never {
  if (error instanceof ApiError) {
    if (typeof error.detail === 'string' && (error.status === 401 || error.status === 409 || error.status === 429)) {
      throw new AuthError(error.detail); // "Incorrect email or password.", "That username is taken.", "Too many attempts..."
    }
    if (error.status === 422) throw new AuthError('Please check the details and try again.');
  }
  if (error instanceof TypeError) throw new AuthError('Can’t reach the server. Is the backend running?');
  throw error;
}

export async function login(email: string, password: string): Promise<SessionUser> {
  try {
    return toSessionUser(await apiRequest<AuthResponse>('/auth/login', { method: 'POST', body: { email, password } }));
  } catch (error) {
    asAuthError(error);
  }
}

export async function register(username: string, email: string, password: string): Promise<SessionUser> {
  try {
    const body = { username: username.trim(), email, password };
    return toSessionUser(await apiRequest<AuthResponse>('/auth/register', { method: 'POST', body }));
  } catch (error) {
    asAuthError(error);
  }
}

/** On app start: the signed-in user if the refresh cookie is still valid. */
export async function restoreSession(): Promise<SessionUser | null> {
  if (!localStorage.getItem(SESSION_HINT)) return null;
  const body = await refreshSession();
  if (!body) localStorage.removeItem(SESSION_HINT); // the cookie expired or was revoked
  return body ? toSessionUser(body) : null;
}

export async function logout(): Promise<void> {
  setAccessToken(null); // forget it right away, even if the request fails
  localStorage.removeItem(SESSION_HINT);
  try {
    await apiRequest<void>('/auth/logout', { method: 'POST' });
  } catch {
    // Already logged out or offline: the local sign-out still happened.
  }
}
