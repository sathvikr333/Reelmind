/*
  What a form accepts. The same rules as the server's (backend/app/schemas.py
  and models.py): the form catches a mistake first, the server has the last
  word. Each returns what's wrong, as a sentence, or '' when it is fine.
*/
export const USERNAME_MAX = 30;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const DISPLAY_NAME_MAX = 50;
export const BIO_MAX = 300;

/** Counts like the server: an emoji is one character, not two. */
export const lengthOf = (text: string) => [...text].length;

export const USERNAME_RULE = 'Use 3 to 30 letters, digits or underscores.';
export const EMAIL_RULE = 'Enter a valid email address, like name@example.com.';
export const PASSWORD_RULE = `Use between ${PASSWORD_MIN} and ${PASSWORD_MAX} characters.`;
export const CODE_RULE = 'Enter the 6 digits from your authenticator app.';
export const RECOVERY_RULE = 'A recovery code has 16 letters and digits.';

export const username = (value: string) => (/^[A-Za-z0-9_]{3,30}$/.test(value.trim()) ? '' : USERNAME_RULE);
export const email = (value: string) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? '' : EMAIL_RULE);
export const newPassword = (value: string) =>
  lengthOf(value) >= PASSWORD_MIN && lengthOf(value) <= PASSWORD_MAX ? '' : PASSWORD_RULE;
/** For a password that exists already: whether it's right, only the server knows. */
export const knownPassword = (value: string) => (value ? '' : 'Enter your password.');
export const sameAs = (value: string, other: string) => (value === other ? '' : 'The two passwords don’t match.');

export function atMost(value: string, max: number): string {
  const over = lengthOf(value.trim()) - max;
  return over > 0 ? `That’s ${over} ${over === 1 ? 'character' : 'characters'} too long.` : '';
}

/** Codes are typed as "123 456" and "abcd-efgh-…": only the signs count. */
export const cleanCode = (value: string) => value.replace(/[\s-]/g, '').toUpperCase();
export const isAppCode = (value: string) => /^[0-9]{6}$/.test(cleanCode(value));
const isRecoveryCode = (value: string) => /^[A-Z2-7]{16}$/.test(cleanCode(value));
export const appCode = (value: string) => (isAppCode(value) ? '' : CODE_RULE);
export const recoveryCode = (value: string) => (isRecoveryCode(value) ? '' : RECOVERY_RULE);
export const eitherCode = (value: string) =>
  isAppCode(value) || isRecoveryCode(value) ? '' : 'Enter the 6 digits from your app, or a recovery code.';
