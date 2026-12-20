import { useState } from 'react';
import { Icon } from '../Icon';
import './StarRating.css';

interface StarRatingProps {
  /** Current rating, 0 = none chosen yet. */
  value: number;
  /** Omit for a read-only display. */
  onChange?: (value: number) => void;
  max?: number;
  label?: string;
}

/*
  Ten clickable stars (matching the database's 1-10 rating). When `onChange`
  is given it behaves like a radio group, so keyboard and screen-reader users
  can set it too: arrow keys move, and the chosen value is announced.
*/
export function StarRating({ value, onChange, max = 10, label = 'Rating' }: StarRatingProps) {
  const [preview, setPreview] = useState(0);
  const shown = preview || value;

  if (!onChange) {
    return (
      <span className="stars stars--static" role="img" aria-label={`${value} out of ${max}`}>
        <Icon name="star" />
        <strong>{value}</strong>
        <small>/ {max}</small>
      </span>
    );
  }

  return (
    <div className="stars" role="radiogroup" aria-label={label} onPointerLeave={() => setPreview(0)}>
      {Array.from({ length: max }, (_, i) => {
        const n = i + 1;
        return (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            aria-label={`${n} out of ${max}`}
            tabIndex={value === n || (value === 0 && n === 1) ? 0 : -1}
            className={`stars__star${n <= shown ? ' is-on' : ''}`}
            onPointerEnter={(event) => event.pointerType === 'mouse' && setPreview(n)}
            onClick={() => onChange(n)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
                event.preventDefault();
                onChange(Math.min(max, (value || 0) + 1));
              }
              if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
                event.preventDefault();
                onChange(Math.max(1, (value || 2) - 1));
              }
            }}
          >
            <Icon name="star" />
          </button>
        );
      })}
      <span className="stars__value" aria-live="polite">
        {shown ? `${shown}/${max}` : 'Tap to rate'}
      </span>
    </div>
  );
}
