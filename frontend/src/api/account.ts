/*
  Password, sessions, email links and account deletion
  (backend/app/routers/account.py). Failures are ApiErrors: `code` says which
  (wrong_password, email_off, bad_link) and `message` is a sentence.
*/
import type { Session } from '../types/settings';
import { startAt, type SessionUser } from './auth';
import { ApiError, apiGet, apiRequest, refreshSession, withRefreshLock } from './client';

/** Some requests replace or end the session while holding the refresh lock, so
    they can't renew an expired token halfway: make sure of one first. */
export async function freshToken(): Promise<void> {
  const { status } = await refreshSession();
  if (status === 'unavailable') throw new ApiError(503, 'Can’t reach the server right now. Please try again.', undefined, 'session_unavailable');
}

/** Signs out every other device; this one continues with new tokens. */
export async function changePassword(currentPassword: string, newPassword: string): Promise<SessionUser> {
  await freshToken();
  return (await startAt('/auth/password', { current_password: currentPassword, new_password: newPassword })).user;
}

export async function getSessions(): Promise<Session[]> {
  const dtos = await apiGet<
    { id: string; device: string; started_at: string; last_active_at: string; current: boolean }[]
  >('/auth/sessions');
  return dtos.map((d) => ({
    id: d.id,
    device: d.device,
    startedAt: d.started_at,
    lastActiveAt: d.last_active_at,
    current: d.current,
  }));
}

export const endOneSession = (id: string) => apiRequest<void>(`/auth/sessions/${id}`, { method: 'DELETE' });
/** Every device, this one included: call signOut() afterwards. */
export async function logoutEverywhere(): Promise<void> {
  await freshToken();
  await withRefreshLock(() => apiRequest<void>('/auth/logout-all', { method: 'POST' }));
}
/** Can't be undone. Call signOut() afterwards. */
export const deleteAccount = (password: string) =>
  apiRequest<void>('/auth/delete-account', { method: 'POST', body: { password } });

// ---------- email links ----------

export const requestVerification = () => apiRequest<void>('/auth/email/verify-request', { method: 'POST' });
export const verifyEmail = (token: string) =>
  apiRequest<void>('/auth/email/verify', { method: 'POST', body: { token } });
/** Same answer whether or not the address has an account. */
export const requestPasswordReset = (email: string) =>
  apiRequest<void>('/auth/password-reset/request', { method: 'POST', body: { email } });
export const resetPassword = (token: string, newPassword: string) =>
  apiRequest<void>('/auth/password-reset/confirm', { method: 'POST', body: { token, new_password: newPassword } });
