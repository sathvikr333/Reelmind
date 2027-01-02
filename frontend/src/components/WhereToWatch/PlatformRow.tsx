import { Icon } from '../Icon';
import { PlatformLogo } from './PlatformLogo';
import type { Row } from './sections';

interface PlatformRowProps {
  row: Row;
  preferred: boolean;
  onPrefer: () => void;
}

/* The link and the "Prefer" toggle sit side by side: a button inside a link
   is invalid HTML, and a click on it would do both things. */
export function PlatformRow({ row, preferred, onPrefer }: PlatformRowProps) {
  const details = (
    <>
      <PlatformLogo name={row.name} logoPath={row.logoPath} />
      <span className="watch__name">{row.name}</span>
      <span className="watch__tags">
        {row.tags.map((tag) => (
          <span key={tag} className={tag === 'Stream' ? 'watch__tag watch__tag--sub' : 'watch__tag'}>
            {tag}
          </span>
        ))}
      </span>
    </>
  );

  return (
    <div className={preferred ? 'watch__row watch__row--preferred' : 'watch__row'}>
      {row.url ? (
        <a className="watch__open" href={row.url} target="_blank" rel="noopener noreferrer">
          {details}
          <span className="watch__action">
            {row.urlKind === 'film' ? 'Watch' : 'Search there'}
            <Icon name={row.urlKind === 'film' ? 'arrow-right' : 'search'} />{' '}
            <span className="visually-hidden">(opens in a new tab)</span>
          </span>
        </a>
      ) : (
        <div className="watch__open">
          {details}
          <span className="watch__action watch__action--none">No direct link</span>
        </div>
      )}
      <button
        type="button"
        className="watch__prefer"
        aria-label={`Prefer ${row.name}`}
        aria-pressed={preferred}
        onClick={onPrefer}
      >
        <span className="watch__check">
          <Icon name="check" />
        </span>
        Prefer
      </button>
    </div>
  );
}
