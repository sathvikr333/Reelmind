/* The shapes of the groups screens while they load (see Skeleton.tsx). */
import { Box, Line, PeopleSkeleton } from '../Skeleton/Skeleton';
import './Groups.css';
import './GroupFilms.css';
import './GroupPage.css';

const times = (count: number) => Array.from({ length: count }, (_, i) => i);

/** `actions`: the cards will have a button under them. */
export function GroupCardsSkeleton({ actions = false }: { actions?: boolean }) {
  return (
    <div className="group-grid">
      {times(3).map((i) => (
        <div key={i} className="group-card">
          <div className="group-card__link">
            <span className="group-cover on-image" />
            <div className="group-card__text">
              <div className="group-card__name">
                <Line width="60%" />
              </div>
              <div className="group-meta">
                <Line width="45%" />
              </div>
            </div>
          </div>
          {actions && (
            <div className="group-card__actions">
              <Box width={92} height={44} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function GroupFilmsSkeleton() {
  return (
    <div className="group-films">
      {times(3).map((i) => (
        <div key={i} className="group-film">
          <span className="group-film__poster" />
          <div className="group-film__main">
            <div className="group-film__title">
              <Line width="55%" />
            </div>
            <div className="group-film__meta">
              <Line width="35%" />
            </div>
            <div className="group-film__rating">
              <Line width="40%" />
            </div>
            <div className="group-film__actions">
              <Box width={72} height={40} />
              <Box width={72} height={40} />
              <Box width={130} height={40} />
            </div>
            <Box width={150} height={40} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function GroupFeedSkeleton() {
  return (
    <ol className="group-feed">
      {times(4).map((i) => (
        <li key={i}>
          <Line width="60%" />
          <time>
            <Line width={90} />
          </time>
        </li>
      ))}
    </ol>
  );
}

export function GroupMembersSkeleton() {
  return (
    <div className="card-panel group-people">
      <PeopleSkeleton />
    </div>
  );
}

/** The whole page, with the section named in the address. */
export function GroupPageSkeleton({ section }: { section: string }) {
  return (
    <>
      <div className="group-hero">
        <span className="group-cover on-image" />
        <div className="group-hero__text">
          <div className="group-hero__eyebrow">
            <Line width={130} />
          </div>
          <div className="group-hero__name">
            <Line width="min(100%, 420px)" />
          </div>
          <div className="group-meta">
            <Line width={220} />
          </div>
          <div className="group-hero__actions">
            <Box width={140} height={48} />
          </div>
          <p />
        </div>
      </div>
      <div className="group-tabs">
        {times(4).map((i) => (
          <span key={i} className="group-tabs__tab">
            <Line width={64} />
          </span>
        ))}
      </div>
      <div className="group-section__head">
        <div className="group-section__title">
          <Line width={200} />
        </div>
        {(section === 'films' || section === 'watchlist') && <Box width={120} height={40} />}
      </div>
      {section === 'activity' ? (
        <GroupFeedSkeleton />
      ) : section === 'members' || section === 'settings' ? (
        <GroupMembersSkeleton />
      ) : (
        <GroupFilmsSkeleton />
      )}
    </>
  );
}
