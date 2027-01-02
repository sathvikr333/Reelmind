import { ApiError } from '../../api/client';
import { atField, explainError, type Problem } from '../../utils/explainError';

export type TwoFactorField = 'password' | 'code';

/** Which of the two was refused, or what else went wrong. */
export function explainTwoFactor(error: unknown): Problem<TwoFactorField> {
  const code = error instanceof ApiError ? error.code : undefined;
  if (code === 'wrong_password') return atField('password', 'That password isn’t right.');
  if (code === 'wrong_code') {
    return atField('code', 'That code isn’t right. Wait for the next one in your app and try that.');
  }
  return explainError(error);
}
