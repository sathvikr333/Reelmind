/*
  The film page's first action. When there is one obvious place to go, it is a
  link straight to that service; otherwise it opens the dialog to choose.
*/
import type { WatchOptions } from '../../api/providers';
import { Icon } from '../Icon';
import { PlatformLogo } from './PlatformLogo';
import { allPlatforms, type Row } from './sections';
import type { WatchState } from './useWatchOptions';
import './WhereToWatch.css';

const LOGOS_SHOWN = 3;

/** The platform to link to directly: your preferred one, or the only one. */
function directPlatform(platforms: Row[], preferredId: number | undefined): Row | undefined {
  const pick = platforms.find((p) => p.id === preferredId && p.url) ?? (platforms.length === 1 ? platforms[0] : undefined);
  return pick?.url ? pick : undefined;
}

interface WatchButtonProps {
  watch: WatchState;
  onOpen: () => void;
}

export function WatchButton({ watch, onOpen }: WatchButtonProps) {
  const options: WatchOptions | null = watch.result.status === 'success' ? watch.result.data : null;
  const platforms = options ? allPlatforms(options, watch.preferred?.id) : [];
  const direct = directPlatform(platforms, watch.preferred?.id);
  const noneListed = options !== null && platforms.length === 0;

  return (
    <div className={direct ? 'watch-action watch-action--split' : 'watch-action'}>
      {direct?.url && (
        <a className="btn btn--primary watch-action__link" href={direct.url} target="_blank" rel="noopener noreferrer">
          {/* key: a new platform must not inherit "this logo failed to load". */}
          <PlatformLogo key={direct.id} name={direct.name} logoPath={direct.logoPath} size="small" />
          <span>
            {direct.urlKind === 'film' ? 'Watch on' : 'Find on'} {direct.name}{' '}
            <span className="visually-hidden">(opens in a new tab)</span>
          </span>
        </a>
      )}
      {/* One button for every state, not one per state: it may change while it
          has focus, or while the dialog waits to give focus back to it. */}
      <button
        key="open"
        type="button"
        className={`btn ${noneListed ? 'btn--ghost' : 'btn--primary'} watch-action__open`}
        aria-haspopup="dialog"
        aria-label={direct ? 'Other ways to watch' : undefined}
        title={direct ? 'Other ways to watch' : undefined}
        onClick={onOpen}
      >
        {direct ? (
          <Icon name="chevron-right" />
        ) : (
          <>
            {/* A film icon, not "play": ReelMind shows where to watch, it doesn't stream. */}
            <Icon name="film" /> {noneListed ? 'Where to watch' : 'Watch movie'}
            {platforms.length > 0 && <LogoStack platforms={platforms} />}
          </>
        )}
      </button>
    </div>
  );
}

function LogoStack({ platforms }: { platforms: Row[] }) {
  const more = platforms.length - LOGOS_SHOWN;
  return (
    <span className="watch-action__logos" aria-hidden="true">
      {platforms.slice(0, LOGOS_SHOWN).map((p) => (
        <PlatformLogo key={p.id} name={p.name} logoPath={p.logoPath} size="small" />
      ))}
      {more > 0 && <span className="watch-action__more">+{more}</span>}
    </span>
  );
}
