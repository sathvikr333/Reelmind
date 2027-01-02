import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { login, register, type SessionUser } from '../../api/auth';
import { ApiError } from '../../api/client';
import { useFeatures } from '../../context/featuresContext';
import { useFormErrors } from '../../hooks/useFormErrors';
import { atField, explainError, type FieldMap } from '../../utils/explainError';
import * as rules from '../../utils/rules';
import { Field, FieldError, FormMessage } from '../Field/Field';
import { PasswordField } from './PasswordField';
import { SubmitButton, type SubmitStatus } from './SubmitButton';
import { TwoFactorStep } from './TwoFactorStep';

interface FormProps {
  onSuccess: (user: SessionUser) => void;
}

const TICK_MS = 700; // let the success tick be seen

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

const LOGIN_FIELDS: FieldMap<'email' | 'password'> = {
  email: { field: 'email', text: rules.EMAIL_RULE },
  password: { field: 'password', text: `A password has at most ${rules.PASSWORD_MAX} characters.` },
};

export function LoginForm({ onSuccess }: FormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState<SubmitStatus>('idle');
  // Only here, in memory: closing the dialog throws it away.
  const [ticket, setTicket] = useState<string | null>(null);
  const [note, setNote] = useState(''); // why we are back at the first step
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const errors = useFormErrors({ email: rules.email(email), password: rules.knownPassword(password) });

  // When it opens, and when coming back from the second step.
  useEffect(() => {
    if (ticket === null) (emailRef.current?.value ? passwordRef : emailRef).current?.focus();
  }, [ticket]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (status !== 'idle') return;
    setNote('');
    if (!errors.check()) return;
    setStatus('loading');
    try {
      const result = await login(email.trim(), password);
      if ('ticket' in result) {
        setPassword(''); // it has done its work
        errors.reset();
        setStatus('idle');
        setTicket(result.ticket);
        return;
      }
      setStatus('success');
      setTimeout(() => onSuccess(result.user), TICK_MS);
    } catch (error) {
      errors.fail(error, explainError(error, LOGIN_FIELDS));
      setStatus('idle');
      // It could be either of the two; the password is the likelier typo.
      if (error instanceof ApiError && error.status === 401) passwordRef.current?.select();
    }
  }

  if (ticket !== null) {
    return (
      <TwoFactorStep
        ticket={ticket}
        onSuccess={onSuccess}
        onRestart={(why) => {
          setNote(why);
          setTicket(null);
        }}
      />
    );
  }

  return (
    <form className="auth-form" ref={errors.form} onSubmit={handleSubmit} noValidate>
      <FormMessage message={errors.message || note} reference={errors.reference} />

      <Field
        label="Email"
        type="email"
        autoComplete="email"
        inputRef={emailRef}
        value={email}
        onChange={(value) => {
          setEmail(value);
          errors.changed('email');
        }}
        onLeave={() => errors.leave('email', email)}
        error={errors.errorOf('email')}
      />
      <PasswordField
        label="Password"
        autoComplete="current-password"
        inputRef={passwordRef}
        value={password}
        onChange={(value) => {
          setPassword(value);
          errors.changed('password');
        }}
        error={errors.errorOf('password')}
      />

      {/* A plain link: this dialog sits outside the router. */}
      <a className="auth__forgot" href="/reset-password">
        Forgot your password?
      </a>

      <SubmitButton status={status}>Log in</SubmitButton>
    </form>
  );
}

type SignupField = 'username' | 'email' | 'password' | 'agreed';
const SIGNUP_FIELDS: FieldMap<SignupField> = {
  username: { field: 'username', text: rules.USERNAME_RULE },
  email: { field: 'email', text: rules.EMAIL_RULE },
  password: { field: 'password', text: rules.PASSWORD_RULE },
};

function explainSignup(error: unknown) {
  // Taken: the server's sentence starts with which of the two it is. When two
  // people sign up at the same instant it can't tell, and says so for both.
  if (error instanceof ApiError && error.status === 409) {
    if (error.message.startsWith('That username is')) {
      return atField<SignupField>('username', 'That username is taken. Try another one.');
    }
    if (error.message.startsWith('That email')) {
      return atField<SignupField>('email', 'That email already has an account. Try logging in.');
    }
  }
  return explainError(error, SIGNUP_FIELDS);
}

export function SignupForm({ onSuccess }: FormProps) {
  const { features } = useFeatures();
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [status, setStatus] = useState<SubmitStatus>('idle');
  const firstRef = useRef<HTMLInputElement>(null);
  const agreedErrorId = useId();
  const errors = useFormErrors<SignupField>({
    username: rules.username(username),
    email: rules.email(email),
    password: rules.newPassword(password),
    agreed: agreed ? '' : 'Please accept the privacy policy to continue.',
  });

  useEffect(() => firstRef.current?.focus(), []);

  const strength = strengthOf(password);
  const agreedError = errors.errorOf('agreed');

  if (!features.signUp) {
    return (
      <p className="auth__closed" role="status">
        New accounts are switched off at the moment. If you already have one, you can still log in; otherwise please
        come back later. Films, ratings and reviews are open to everyone.
      </p>
    );
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (status !== 'idle' || !errors.check()) return;
    setStatus('loading');
    try {
      const user = await register(username.trim(), email.trim(), password);
      setStatus('success');
      setTimeout(() => onSuccess(user), TICK_MS);
    } catch (error) {
      errors.fail(error, explainSignup(error));
      setStatus('idle');
    }
  }

  return (
    <form className="auth-form" ref={errors.form} onSubmit={handleSubmit} noValidate>
      <FormMessage message={errors.message} reference={errors.reference} />

      <Field
        label="Username"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        hint="3 to 30 letters, digits or underscores."
        inputRef={firstRef}
        value={username}
        onChange={(value) => {
          setUsername(value);
          errors.changed('username');
        }}
        onLeave={() => errors.leave('username', username)}
        error={errors.errorOf('username')}
      />
      <Field
        label="Email"
        type="email"
        autoComplete="email"
        value={email}
        onChange={(value) => {
          setEmail(value);
          errors.changed('email');
        }}
        onLeave={() => errors.leave('email', email)}
        error={errors.errorOf('email')}
      />

      <div>
        <PasswordField
          label="Password"
          autoComplete="new-password"
          hint="At least 8 characters. Longer is stronger."
          value={password}
          onChange={(value) => {
            setPassword(value);
            errors.changed('password');
          }}
          onLeave={() => errors.leave('password', password)}
          error={errors.errorOf('password')}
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
          aria-invalid={agreedError ? true : undefined}
          aria-describedby={agreedError ? agreedErrorId : undefined}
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
      <FieldError id={agreedErrorId}>{agreedError}</FieldError>

      <SubmitButton status={status}>Create account</SubmitButton>
    </form>
  );
}
