import { useRef, useState } from 'react';
import { disableTwoFactor, getTwoFactor, newRecoveryCodes } from '../../api/twoFactor';
import { useFeatures } from '../../context/featuresContext';
import { useToast } from '../../context/toastContext';
import { useAsync } from '../../hooks/useAsync';
import type { TwoFactorStatus } from '../../types/settings';
import { ErrorState } from '../ErrorState/ErrorState';
import { TwoFactorDialog } from './TwoFactorDialog';
import { ConfirmBoth } from './ConfirmBoth';
import { SetupSteps } from './SetupSteps';
import './TwoFactor.css';

const FEW_CODES = 3;

/* Settings > Account & security: a second step when signing in. */
export function TwoFactorSettings({ onEnabled }: { onEnabled: () => void }) {
  const [version, setVersion] = useState(0);
  const status = useAsync(getTwoFactor, [version]);
  // The panel stays as it was while the new state is on its way.
  const [known, setKnown] = useState<TwoFactorStatus | null>(null);
  if (status.status === 'success' && status.data !== known) setKnown(status.data);

  return (
    <section className="card-panel two-factor" aria-labelledby="two-factor-title">
      <h3 className="settings__heading" id="two-factor-title" tabIndex={-1}>
        Two-factor sign-in{' '}
        {known && <span className="settings__badge">{known.enabled ? 'On' : 'Off'}</span>}
      </h3>
      <p className="settings__note">
        After your password, ReelMind asks for a code from an app on your phone. Somebody who finds out your password
        still can’t get in.
      </p>
      {!known && status.status === 'loading' && <p className="settings__note">Checking…</p>}
      {status.status === 'error' && (
        <ErrorState message="Couldn’t check your two-factor sign-in." onRetry={status.reload} />
      )}
      {known && <Panel state={known} onChanged={() => setVersion((n) => n + 1)} onEnabled={onEnabled} />}
    </section>
  );
}

interface PanelProps {
  state: TwoFactorStatus;
  onChanged: () => void;
  onEnabled: () => void;
}

function Panel({ state, onChanged, onEnabled }: PanelProps) {
  const { features } = useFeatures();
  const { show } = useToast();
  const [open, setOpen] = useState<'setup' | 'codes' | 'off' | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const done = useRef(false);
  const switchedOn = useRef(false);

  function close() {
    setOpen(null);
    setCodes(null); // shown once, then gone from memory too
    if (!done.current) return;
    done.current = false;
    if (switchedOn.current) {
      // Not earlier: it would lie over the codes.
      switchedOn.current = false;
      show({ kind: 'success', text: 'Two-factor sign-in is on. Your other devices have been signed out.' });
    }
    onChanged();
    // The button that opened the dialog may be gone now.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) document.getElementById('two-factor-title')?.focus();
    });
  }

  function showCodes(list: string[]) {
    done.current = true;
    setCodes(list);
  }

  const { enabled, available, recoveryCodesLeft: left } = state;
  return (
    <>
      {enabled ? (
        <>
          {!available && (
            <p className="settings__note">
              App codes can’t be checked at the moment. A recovery code works everywhere a code is asked for.
            </p>
          )}
          <p className={left <= FEW_CODES ? 'two-factor__few' : 'settings__note'}>
            {left === 0
              ? 'You have no recovery codes left. Without one, losing your phone means losing your account. Make new ones now.'
              : `${left} unused recovery ${left === 1 ? 'code' : 'codes'} left.${left <= FEW_CODES ? ' Make new ones before they run out.' : ''}`}
          </p>
          <div className="settings__row">
            <button type="button" className="btn btn--ghost" onClick={() => setOpen('codes')}>
              New recovery codes
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => setOpen('off')}>
              Switch off
            </button>
          </div>
        </>
      ) : features.twoFactor && available ? (
        <button type="button" className="btn btn--primary" onClick={() => setOpen('setup')}>
          Set up
        </button>
      ) : (
        <p className="settings__note">Setting this up isn’t possible at the moment. Please try again another time.</p>
      )}

      <TwoFactorDialog
        open={open !== null}
        title={
          codes
            ? 'Save your recovery codes'
            : open === 'off'
              ? 'Switch off two-factor sign-in?'
              : open === 'codes'
                ? 'New recovery codes'
                : 'Set up two-factor sign-in'
        }
        codes={codes}
        onClose={close}
      >
        {open === 'setup' && (
          <SetupSteps
            onEnabled={(list) => {
              showCodes(list);
              switchedOn.current = true;
              onEnabled();
            }}
          />
        )}
        {open === 'codes' && (
          <ConfirmBoth
            text="This makes ten new codes. The ones you have now stop working."
            button="Make new codes"
            onConfirm={async (password, code) => showCodes(await newRecoveryCodes(password, code))}
          />
        )}
        {open === 'off' && (
          <ConfirmBoth
            text="Signing in will only take your email and password again, and your recovery codes stop working."
            button="Switch off"
            onConfirm={async (password, code) => {
              await disableTwoFactor(password, code);
              done.current = true;
              show({ kind: 'success', text: 'Two-factor sign-in is off.' });
              close();
            }}
          />
        )}
      </TwoFactorDialog>
    </>
  );
}
