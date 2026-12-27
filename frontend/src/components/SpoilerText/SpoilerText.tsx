import { useEffect, useRef, useState } from 'react';
import { usePreferences } from '../../context/preferencesContext';
import './SpoilerText.css';

interface SpoilerTextProps {
  text: string;
  hasSpoilers: boolean;
  className?: string;
  /** Which review, for the button's label: "of Heat" or "by ada". */
  about?: string;
}

/*
  Review text that may spoil a film. While hidden the words are not in the page
  at all (blurring them would still let screen readers and selection get them).
*/
export function SpoilerText({ text, hasSpoilers, className = '', about }: SpoilerTextProps) {
  const { preferences } = usePreferences();
  const [shown, setShown] = useState(false);
  const revealed = useRef<HTMLParagraphElement>(null);

  // The button is gone once pressed: move focus to what it revealed.
  useEffect(() => {
    if (shown) revealed.current?.focus();
  }, [shown]);

  if (hasSpoilers && preferences.hideSpoilers && !shown) {
    return (
      <p className={`${className} spoiler`}>
        <span>This review contains spoilers.</span>
        <button
          type="button"
          className="btn btn--ghost btn--small"
          aria-label={about && `Show review ${about}`}
          onClick={() => setShown(true)}
        >
          Show review
        </button>
      </p>
    );
  }
  return (
    <p className={className} ref={revealed} tabIndex={shown ? -1 : undefined}>
      {text}
    </p>
  );
}
