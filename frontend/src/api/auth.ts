/*
  PRETEND authentication: this is a user-interface demo only.

  No account is created, no password is checked or stored anywhere, and
  nothing here is secure. It only simulates the waiting and the failures a real
  login has, so the screens (loading, error, success) can be built and tested.
  When the FastAPI backend exists (Argon2 hashing + JWT), these two functions
  become `POST /auth/login` and `POST /auth/register`, and nothing else in the
  UI needs to change.

  Demo triggers, to see the error states:
    - Log in with the password  wrong         -> "Incorrect email or password"
    - Sign up with the email    taken@example.com -> "already registered"
*/
export interface SessionUser {
  name: string;
  email: string;
}

export class AuthError extends Error {}

const LATENCY_MS = 1100;

function delay<T>(produce: () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(produce());
      } catch (error) {
        reject(error);
      }
    }, LATENCY_MS);
  });
}

export function login(email: string, password: string): Promise<SessionUser> {
  return delay(() => {
    if (password === 'wrong') throw new AuthError('Incorrect email or password.');
    // A real server would look the name up. We invent one from the email.
    const name = email
      .split('@')[0]
      .split(/[._-]+/)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
    return { name, email: email.toLowerCase() };
  });
}

export function register(name: string, email: string): Promise<SessionUser> {
  return delay(() => {
    if (email.toLowerCase() === 'taken@example.com') throw new AuthError('That email is already registered. Try logging in.');
    return { name: name.trim(), email: email.toLowerCase() };
  });
}
