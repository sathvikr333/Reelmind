import { Link } from 'react-router-dom';
import { getGroupFeed } from '../../api/groups';
import { usePaged } from '../../hooks/usePaged';
import type { GroupEvent } from '../../types/social';
import { ErrorState } from '../ErrorState/ErrorState';
import { ShowMore } from '../ShowMore/ShowMore';
import { Loading } from '../Skeleton/Skeleton';
import { GroupFeedSkeleton } from './GroupSkeletons';

const when = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

function Sentence({ event }: { event: GroupEvent }) {
  const actor = <Link to={`/u/${event.actor.username}`}>{event.actor.displayName || event.actor.username}</Link>;
  const film = event.film ? <Link to={`/movie/${event.film.id}`}>{event.film.title}</Link> : 'a film';
  switch (event.kind) {
    case 'created':
      return <p>{actor} created the group.</p>;
    case 'joined':
      return <p>{actor} joined.</p>;
    case 'left':
      return <p>{actor} left.</p>;
    case 'recommended':
      return (
        <p>
          {actor} recommended {film}.
        </p>
      );
    case 'watchlisted':
      return (
        <p>
          {actor} added {film} to the watchlist.
        </p>
      );
  }
}

export function GroupActivity({ groupId }: { groupId: number }) {
  const paged = usePaged<GroupEvent>((cursor) => getGroupFeed(groupId, cursor), String(groupId));

  return (
    <section>
      <h2 className="group-section__title">Activity</h2>
      {paged.status === 'loading' && (
        <Loading what="activity">
          <GroupFeedSkeleton />
        </Loading>
      )}
      {paged.status === 'error' && <ErrorState message="Could not load the activity." onRetry={paged.reload} />}
      {paged.status === 'success' && (
        <>
          {paged.items.length === 0 && <p className="note">Nothing has happened yet.</p>}
          <ol className="group-feed">
            {paged.items.map((event) => (
              <li key={event.id}>
                <Sentence event={event} />
                <time dateTime={event.createdAt}>{when.format(new Date(event.createdAt))}</time>
              </li>
            ))}
          </ol>
          <ShowMore paged={paged} />
        </>
      )}
    </section>
  );
}
