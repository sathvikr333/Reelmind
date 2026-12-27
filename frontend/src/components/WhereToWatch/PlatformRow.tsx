import { useState } from 'react';
import { logoUrl } from '../../api/images';
import { Icon } from '../Icon';
import type { Row } from './sections';

interface PlatformRowProps {
  row: Row;
  preferred: boolean;
  onPick: () => void;
}

/* A toggle button, not a link: it remembers your platform and goes nowhere. */
export function PlatformRow({ row, preferred, onPick }: PlatformRowProps) {
  const [broken, setBroken] = useState(false);
  const logo = logoUrl(row.logoPath);

  return (
    <button type="button" className="watch__row" aria-pressed={preferred} onClick={onPick}>
      <span className="watch__logo" aria-hidden="true">
        {logo && !broken ? (
          <img src={logo} alt="" width={40} height={40} onError={() => setBroken(true)} />
        ) : (
          // Spread, not [0]: it keeps a character made of two code units whole.
          [...row.name][0]
        )}
      </span>
      <span className="watch__name">{row.name}</span>
      <span className="watch__tags">
        {row.tags.map((tag) => (
          <span key={tag} className={tag === 'Stream' ? 'watch__tag watch__tag--sub' : 'watch__tag'}>
            {tag}
          </span>
        ))}
      </span>
      {/* Hidden from screen readers: aria-pressed already says it. */}
      <span className="watch__pick" aria-hidden="true">
        {preferred ? (
          <>
            <Icon name="check" /> Preferred
          </>
        ) : (
          'Prefer'
        )}
      </span>
    </button>
  );
}
