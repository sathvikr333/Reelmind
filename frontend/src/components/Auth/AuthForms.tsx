import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { motion } from 'motion/react';
import { AuthError, login, register, type SessionUser } from '../../api/auth';
import { Icon } from '../Icon';
import { PasswordField } from './PasswordField';

type Status = 'idle' | 'loading' | 'success';

interface FormProps {
  onSuccess: (user: SessionUser) => void;
}

const EMAIL = /^\S+@\S+\.\S+$/;
// Same rule as the server (backend/app/schemas.py), so the form catches it first.
const USERNAME = /^[A-Za-z0-9_]{3,30}$/;

/* Shared by both forms: the loading spinner / success tick on the submit button. */
function SubmitButton({ status, children }: { status: Status; children: string }) {
  return (
    <button type="submit" className="btn btn--primary auth__submit" disabled={status !== 'idle'}>
      {status === 'loading' && (
        <>
          <span className="spinner" aria-hidden="true" /> Please wait…
        </>
      )}
      {status === 'success' && (
        <>
          <Icon name="check" /> Done
        </>
      )}
      {status === 'idle' && children}
    </button>
  );
}

/* How strong is this password? 0 (empty) to 4. Length and variety, not magic. */
function strengthOf(password: string): number {
  if (!password) return 0;
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score++;
  if (/\d/.test(password) && /[^A-Za-z0-9]/.test(password)) score++;
  return Math.max(1, score);
}
const STRENGTH_LABEL = ['', 'Weak', 'Fair', 'Good', 'Strong'];

export function LoginForm({ onSuccess }: FormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [touched, setTouched] = useState({ email: false, password: false });
  const [status, setStatus] = useState<Status>('idle');
  const [serverError, setServerError] = useState('');
  const emailId = useId();
  const firstRef = useRef<HTMLInputElement>(null);

  useEffect(() => firstRef.current?.focus(), []);

  const emailError = !EMAIL.test(email.trim()) ? 'Enter a valid email address.' : '';
  const passwordError = !password ? 'Enter your password.' : '';

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched({ email: true, password: true });
    setServerError('');
    if (emailError || passwordError) return;

    setStatus('loading');
    try {
      const user = await login(email.trim(), password);
      setStatus('success');
      setTimeout(() => onSuccess(user), 700); // let the success tick be seen
    } catch (error) {
      setServerError(error instanceof AuthError ? error.message : 'Something went wrong. Please try again.');
      setStatus('idle');
    }
  }

  return (
    <form className="auth-form" onSubmit={handleSubmit} noValidate>
      {serverError && (
        <motion.p className="auth__banner" role="alert" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }}>
          {serverError}
        </motion.p>
      )}

      <div className="auth-field">
        <label htmlFor={emailId}>Email</label>
        <input
          id={emailId}
          ref={firstRef}
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          onBlur={() => setTouched((t) => ({ ...t, email: true }))}
          autoComplete="email"
          aria-invalid={touched.email && emailError ? true : undefined}
        />
        {touched.email && emailError && <em role="alert">{emailError}</em>}
      </div>

      <PasswordField
        label="Password"
        value={password}
        onChange={setPassword}
        onBlur={() => setTouched((t) => ({ ...t, password: true }))}
        error={touched.password ? passwordError : ''}
        autoComplete="current-password"
      />

      {/* A plain link: this dialog sits outside the router. */}
      <a className="auth__forgot" href="/reset-password">
        Forgot your password?
      </a>

      <SubmitButton status={status}>Log in</SubmitButton>
    </form>
  );
}

export function SignupForm({ onSuccess }: FormProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [touched, setTouched] = useState({ name: false, email: false, password: false, agreed: false });
  const [status, setStatus] = useState<Status>('idle');
  const [serverError, setServerError] = useState('');
  const nameId = useId();
  const emailId = useId();
  const firstRef = useRef<HTMLInputElement>(null);

  useEffect(() => firstRef.current?.focus(), []);

  const nameError = !USERNAME.test(name.trim()) ? '3–30 letters, numbers or underscores.' : '';
  const emailError = !EMAIL.test(email.trim()) ? 'Enter a valid email address.' : '';
  const passwordError =
    password.length < 8 ? 'Use at least 8 characters.' : !/\d/.test(password) || !/[A-Za-z]/.test(password) ? 'Mix letters and numbers.' : '';
  const agreedError = agreed ? '' : 'Please accept the privacy policy to continue.';
  const strength = strengthOf(password);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched({ name: true, email: true, password: true, agreed: true });
    setServerError('');
    if (nameError || emailError || passwordError || agreedError) return;

    setStatus('loading');
    try {
      const user = await register(name, email.trim(), password);
      setStatus('success');
      setTimeout(() => onSuccess(user), 700);
    } catch (error) {
      setServerError(error instanceof AuthError ? error.message : 'Something went wrong. Please try again.');
      setStatus('idle');
    }
  }

  return (
    <form className="auth-form" onSubmit={handleSubmit} noValidate>
      {serverError && (
        <motion.p className="auth__banner" role="alert" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }}>
          {serverError}
        </motion.p>
      )}

      <div className="auth-field">
        <label htmlFor={nameId}>Username</label>
        <input
          id={nameId}
          ref={firstRef}
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => setTouched((t) => ({ ...t, name: true }))}
          autoComplete="username"
          aria-invalid={touched.name && nameError ? true : undefined}
        />
        {touched.name && nameError && <em role="alert">{nameError}</em>}
      </div>

      <div className="auth-field">
        <label htmlFor={emailId}>Email</label>
        <input
          id={emailId}
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          onBlur={() => setTouched((t) => ({ ...t, email: true }))}
          autoComplete="email"
          aria-invalid={touched.email && emailError ? true : undefined}
        />
        {touched.email && emailError && <em role="alert">{emailError}</em>}
      </div>

      <div>
        <PasswordField
          label="Password"
          value={password}
          onChange={setPassword}
          onBlur={() => setTouched((t) => ({ ...t, password: true }))}
          error={touched.password ? passwordError : ''}
          autoComplete="new-password"
          hint="8+ characters, with letters and numbers."
        />
        <div className="strength" aria-hidden={password === ''}>
          <div className={`strength__bars strength__bars--${strength}`}>
            <span />
            <span />
            <span />
            <span />
          </div>
          <small>{password ? STRENGTH_LABEL[strength] : ''}</small>
        </div>
      </div>

      <label className="auth__check">
        <input
          type="checkbox"
          checked={agreed}
          onChange={(event) => setAgreed(event.target.checked)}
          onBlur={() => setTouched((t) => ({ ...t, agreed: true }))}
        />
        <span>
          I have read the{' '}
          {/* A new tab, so what you typed here isn't lost. */}
          <a href="/privacy" target="_blank" rel="noreferrer">
            privacy policy
          </a>
          .
        </span>
      </label>
      {touched.agreed && agreedError && <em className="auth__check-error" role="alert">{agreedError}</em>}

      <SubmitButton status={status}>Create account</SubmitButton>
    </form>
  );
}
