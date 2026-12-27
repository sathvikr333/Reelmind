import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { acceptConnection, connect, endConnection } from '../../api/people';
import type { Relationship } from '../../types/social';
import { ConfirmDialog } from '../ConfirmDialog/ConfirmDialog';
import { Icon } from '../Icon';
import './ConnectButton.css';

interface ConnectButtonProps {
  username: string;
  /** How to call them in the button labels; "@username" if not given. */
  name?: string;
  relationship: Relationship;
  /** false = the server says you may not ask them, so no Connect button. */
  canConnect?: boolean;
  onChange?: (relationship: Relationship) => void;
}

/* Where you stand with someone, and what you can do about it. */
export function ConnectButton({ username, name = `@${username}`, relationship, canConnect = true, onChange }: ConnectButtonProps) {
  // Our own copy, so it updates even if the parent ignores onChange. A new
  // prop (a reloaded list) wins.
  const [state, setState] = useState({ from: relationship, value: relationship });
  if (state.from !== relationship) setState({ from: relationship, value: relationship });
  const value = state.from === relationship ? state.value : relationship;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  // canConnect describes the state we were given. Once you have withdrawn or
  // disconnected yourself, offer Connect again; the server still decides.
  const [moved, setMoved] = useState(false);
  const running = useRef(false); // a second click can arrive before "busy" renders
  const box = useRef<HTMLDivElement>(null);
  const acted = useRef(false);

  // The pressed button is usually replaced by another: don't drop focus.
  useEffect(() => {
    if (!acted.current || busy || confirming) return;
    acted.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    (box.current?.querySelector('button') ?? box.current)?.focus();
  }, [value, busy, confirming]);

  function apply(next: Relationship) {
    setMoved(true);
    setState({ from: relationship, value: next });
    onChange?.(next);
  }

  async function run(action: (username: string) => Promise<Relationship>) {
    if (running.current) return;
    running.current = true;
    acted.current = true;
    setBusy(true);
    setError('');
    try {
      apply(await action(username));
    } catch (e) {
      setError(e instanceof ApiError && typeof e.detail === 'string' ? e.detail : 'That didn’t work. Please try again.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  if (value === 'self') return null;

  return (
    <div className="connect" ref={box} tabIndex={-1}>
      {value === 'none' && (canConnect || moved) && (
        <button
          type="button"
          className="btn btn--primary btn--small"
          aria-disabled={busy || undefined}
          aria-label={`Connect with ${name}`}
          onClick={() => run(connect)}
        >
          <Icon name="plus" /> {busy ? 'Sending…' : 'Connect'}
        </button>
      )}
      {value === 'requested' && (
        <>
          <span className="connect__state">Requested</span>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            aria-disabled={busy || undefined}
            aria-label={`Withdraw request to ${name}`}
            onClick={() => run(endConnection)}
          >
            {busy ? 'Withdrawing…' : 'Withdraw request'}
          </button>
        </>
      )}
      {value === 'wants_to_connect' && (
        <>
          <span className="connect__state">Wants to connect</span>
          <button
            type="button"
            className="btn btn--primary btn--small"
            aria-disabled={busy || undefined}
            aria-label={`Accept request from ${name}`}
            onClick={() => run(acceptConnection)}
          >
            Accept
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            aria-disabled={busy || undefined}
            aria-label={`Decline request from ${name}`}
            onClick={() => run(endConnection)}
          >
            Decline
          </button>
        </>
      )}
      {value === 'connected' && (
        <>
          <span className="connect__state connect__state--on">
            <Icon name="check" /> Connected
          </span>
          <button
            type="button"
            className="btn btn--link btn--small"
            aria-label={`Disconnect from ${name}`}
            onClick={() => setConfirming(true)}
          >
            Disconnect
          </button>
        </>
      )}
      {error && (
        <p className="form-error connect__error" role="alert">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={confirming}
        title={`Disconnect from @${username}?`}
        confirmLabel="Disconnect"
        onClose={() => setConfirming(false)}
        onConfirm={async () => {
          acted.current = true;
          apply(await endConnection(username));
        }}
      >
        <p>You will stop seeing what each of you shares only with connections. You can ask to connect again later.</p>
      </ConfirmDialog>
    </div>
  );
}
