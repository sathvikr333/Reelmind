import { useEffect, useId, useRef } from 'react';
import { FieldError } from '../Field/Field';
import { CopyButton } from './CopyButton';

interface RecoveryCodesProps {
  codes: string[];
  saved: boolean;
  onSaved: (saved: boolean) => void;
  /** Goes up each time somebody tries to leave without saving. */
  reminded: number;
  onDone: () => void;
}

function download(codes: string[]) {
  const text = `ReelMind recovery codes\r\nEach one signs you in once, instead of a code from your app.\r\n\r\n${codes.join('\r\n')}\r\n`;
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'reelmind-recovery-codes.txt';
  link.click();
  // Not at once: some browsers start reading it a moment later.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function RecoveryCodes({ codes, saved, onSaved, reminded, onDone }: RecoveryCodesProps) {
  const tick = useRef<HTMLInputElement>(null);
  const errorId = useId();
  useEffect(() => {
    if (reminded) tick.current?.focus();
  }, [reminded]);
  const missing = reminded > 0 && !saved ? 'Save the codes first, then tick this. They won’t be shown again.' : '';

  return (
    <>
      <p>
        If you lose your phone, one of these signs you in instead of the app. Each works once. Keep them somewhere safe,
        but not only on that phone.
      </p>
      <ul className="two-factor__codes" aria-label="Recovery codes">
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      <div className="two-factor__row">
        <CopyButton text={codes.join('\n')} label="Copy all" />
        <button type="button" className="btn btn--ghost" onClick={() => download(codes)}>
          Download
        </button>
      </div>
      <label className="two-factor__tick">
        <input
          ref={tick}
          type="checkbox"
          checked={saved}
          onChange={(event) => onSaved(event.target.checked)}
          aria-invalid={missing ? true : undefined}
          aria-describedby={missing ? errorId : undefined}
        />
        <span>I’ve saved these codes</span>
      </label>
      <FieldError id={errorId}>{missing}</FieldError>
      <div className="two-factor__row">
        <button type="button" className="btn btn--primary" onClick={onDone}>
          Done
        </button>
      </div>
    </>
  );
}
