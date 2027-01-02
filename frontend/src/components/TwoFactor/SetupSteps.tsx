import { useEffect, useRef, useState, type FormEvent } from 'react';
import { enableTwoFactor, startTwoFactor, type TwoFactorSetup } from '../../api/twoFactor';
import { ApiError } from '../../api/client';
import { useFormErrors } from '../../hooks/useFormErrors';
import * as rules from '../../utils/rules';
import { PasswordField } from '../Auth/PasswordField';
import { Field, FormMessage } from '../Field/Field';
import { CopyButton } from './CopyButton';
import { explainTwoFactor, type TwoFactorField } from './explain';

/* Password, then the QR code and a first code from the app. The third step,
   the recovery codes, is drawn by the dialog. */
export function SetupSteps({ onEnabled }: { onEnabled: (codes: string[]) => void }) {
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  return (
    <>
      <p className="two-factor__step">Step {setup ? 2 : 1} of 3</p>
      {setup ? (
        <ScanStep setup={setup} onEnabled={onEnabled} onStartAgain={() => setSetup(null)} />
      ) : (
        <PasswordStep onReady={setSetup} />
      )}
    </>
  );
}

function PasswordStep({ onReady }: { onReady: (setup: TwoFactorSetup) => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const errors = useFormErrors<TwoFactorField>({ password: rules.knownPassword(password), code: '' });
  useEffect(() => first.current?.focus(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !errors.check()) return;
    setBusy(true);
    try {
      onReady(await startTwoFactor(password));
    } catch (error) {
      errors.fail(error, explainTwoFactor(error));
      setBusy(false);
    }
  }

  return (
    <form className="two-factor__form" ref={errors.form} onSubmit={submit} noValidate>
      <p>
        You need an authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator or 2FAS. First
        confirm that it’s you.
      </p>
      <PasswordField
        label="Your password"
        autoComplete="current-password"
        inputRef={first}
        value={password}
        onChange={(value) => {
          setPassword(value);
          errors.changed('password');
        }}
        error={errors.errorOf('password')}
      />
      <FormMessage message={errors.message} reference={errors.reference} />
      <div className="two-factor__row">
        <button type="submit" className="btn btn--primary" aria-disabled={busy || undefined}>
          {busy ? 'Checking…' : 'Continue'}
        </button>
      </div>
    </form>
  );
}

interface ScanStepProps {
  setup: TwoFactorSetup;
  onEnabled: (codes: string[]) => void;
  onStartAgain: () => void;
}

function ScanStep({ setup, onEnabled, onStartAgain }: ScanStepProps) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const intro = useRef<HTMLParagraphElement>(null);
  const errors = useFormErrors<TwoFactorField>({ password: '', code: rules.appCode(code) });
  // Not the code field: on a phone the keyboard would cover the QR code.
  useEffect(() => intro.current?.focus(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !errors.check()) return;
    setBusy(true);
    try {
      onEnabled(await enableTwoFactor(rules.cleanCode(code)));
    } catch (error) {
      // Another tab started a setup of its own, or finished this one.
      if (error instanceof ApiError && error.code === 'two_factor_not_set_up') return onStartAgain();
      errors.fail(error, explainTwoFactor(error));
      setBusy(false);
    }
  }

  return (
    <form className="two-factor__form" ref={errors.form} onSubmit={submit} noValidate>
      <p ref={intro} tabIndex={-1}>
        Scan this with your authenticator app. If the app is on this device, or you can’t scan, add the account by hand
        with the key below.
      </p>
      <img className="two-factor__qr" src={setup.qr} alt="QR code with the key below" />
      <div className="two-factor__key">
        <span id="two-factor-key">Key</span>
        <code aria-labelledby="two-factor-key">{setup.secret.match(/.{1,4}/g)?.join(' ')}</code>
        <CopyButton text={setup.secret} label="Copy key" />
      </div>
      <Field
        label="Code from the app"
        hint="The 6 digits the app now shows for ReelMind."
        inputMode="numeric"
        autoComplete="one-time-code"
        value={code}
        onChange={(value) => {
          setCode(value);
          errors.changed('code');
        }}
        onLeave={() => errors.leave('code', code)}
        error={errors.errorOf('code')}
      />
      <FormMessage message={errors.message} reference={errors.reference} />
      <div className="two-factor__row">
        <button type="submit" className="btn btn--primary" aria-disabled={busy || undefined}>
          {busy ? 'Checking…' : 'Switch on'}
        </button>
      </div>
    </form>
  );
}
