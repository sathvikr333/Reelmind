/*
  Two-factor sign-in, for the account that is signed in
  (backend/app/routers/two_factor.py). The secret and the recovery codes pass
  through here once: they are for the screen, never for storage.
*/
import type { TwoFactorStatus } from '../types/settings';
import { freshToken } from './account';
import { startAt } from './auth';
import { apiGet, apiRequest, type AuthResponse } from './client';

export async function getTwoFactor(): Promise<TwoFactorStatus> {
  const dto = await apiGet<{ available: boolean; enabled: boolean; recovery_codes_left: number }>('/me/two-factor');
  return { available: dto.available, enabled: dto.enabled, recoveryCodesLeft: dto.recovery_codes_left };
}

export interface TwoFactorSetup {
  /** For typing in by hand. */
  secret: string;
  /** A data: address, ready for <img src>. */
  qr: string;
}

/** Changes nothing yet: that takes a code from the app. */
export async function startTwoFactor(password: string): Promise<TwoFactorSetup> {
  const dto = await apiRequest<{ secret: string; qr_svg: string }>('/me/two-factor/setup', {
    method: 'POST',
    body: { password },
  });
  return { secret: dto.secret, qr: dto.qr_svg };
}

/** Switches it on, signs every other device out, and gives the recovery codes. */
export async function enableTwoFactor(code: string): Promise<string[]> {
  await freshToken();
  const { answer } = await startAt<AuthResponse & { recovery_codes: string[] }>('/me/two-factor/enable', { code });
  return answer.recovery_codes;
}

export const disableTwoFactor = (password: string, code: string) =>
  apiRequest<void>('/me/two-factor/disable', { method: 'POST', body: { password, code } });

/** A fresh set; the old codes stop working. */
export async function newRecoveryCodes(password: string, code: string): Promise<string[]> {
  const dto = await apiRequest<{ recovery_codes: string[] }>('/me/two-factor/recovery-codes', {
    method: 'POST',
    body: { password, code },
  });
  return dto.recovery_codes;
}
