import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getOpinions, type GroupFilmView } from '../../api/groups';
import { posterUrl } from '../../api/images';
import { useAsync } from '../../hooks/useAsync';
import type { GroupFilm, Vote } from '../../types/social';
import { ErrorState } from '../ErrorState/ErrorState';
import { Icon } from '../Icon';
import { PosterFallback } from '../PosterFallback/PosterFallback';
import { SpoilerText } from '../SpoilerText/SpoilerText';

interface GroupFilmCardProps {
  groupId: number;
  film: GroupFilm;
  view: GroupFilmView;
  busy: boolean;
  canRemove: boolean;
  onVote: (value: Vote | null) => void;
  onMove: (change: { recommended?: boolean; onWatchlist?: boolean }, done: string) => void;
  onRemove: () => void;
}

export function GroupFilmCard({ groupId, film, view, busy, canRemove, onVote, onMove, onRemove }: GroupFilmCardProps) {
  const [showOpinions, setShowOpinions] = useState(false);
  const { title, releaseYear, posterPath, id } = film.film;
  const adder = film.addedBy;
  const takeOff = useRef<HTMLButtonElement>(null);
  const recommending = useRef(false);

  // On the watchlist, "Recommend" goes away once it worked: move to its neighbour.
  useEffect(() => {
    if (!film.recommended || !recommending.current) return;
    recommending.current = false;
    if (document.activeElement === document.body) takeOff.current?.focus();
  }, [film.recommended]);

  const vote = (side: Vote, label: string, count: number) => (
    <button
      type="button"
      className="btn btn--ghost btn--small"
      aria-pressed={film.myVote === side}
      aria-label={`${label} ${title}, ${count}`}
      onClick={() => onVote(film.myVote === side ? null : side)}
    >
      <Icon name={side === 'like' ? 'thumb-up' : 'thumb-down'} /> {count}
    </button>
  );

  const move = (label: string, change: { recommended?: boolean; onWatchlist?: boolean }, done: string) => (
    <button
      ref={change.onWatchlist === false ? takeOff : undefined}
      type="button"
      className="btn btn--link btn--small"
      aria-disabled={busy || undefined}
      aria-label={`${label}: ${title}`}
      onClick={() => {
        recommending.current = change.recommended === true;
        onMove(change, done);
      }}
    >
      {label}
    </button>
  );

  return (
    <li className="group-film">
      <Link to={`/movie/${id}`} className="group-film__poster" aria-hidden="true" tabIndex={-1}>
        {posterPath ? (
          <img src={posterUrl(posterPath, 'w185')} alt="" loading="lazy" />
        ) : (
          <PosterFallback title={title} year={releaseYear ? String(releaseYear) : null} />
        )}
      </Link>
      <div className="group-film__main">
        <h3 className="group-film__title">
          <Link to={`/movie/${id}`}>{title}</Link> {releaseYear && <span>{releaseYear}</span>}
        </h3>
        <p className="group-film__meta">
          Added by{' '}
          {adder ? <Link to={`/u/${adder.username}`}>{adder.displayName || adder.username}</Link> : 'a former member'}
        </p>
        {film.note && <blockquote className="group-film__note">{film.note}</blockquote>}
        <p className="group-film__rating">
          <Icon name="star" />
          {film.memberRatingAvg === null
            ? 'No member ratings yet'
            : `Members: ${film.memberRatingAvg.toFixed(1)} out of 10 (${film.memberRatingCount})`}
        </p>
        <div className="group-film__actions">
          {vote('like', 'Like', film.likes)}
          {vote('dislike', 'Dislike', film.dislikes)}
          {view === 'recommended' ? (
            film.onWatchlist ? (
              move('Take off watchlist', { onWatchlist: false }, `${title} is off the watchlist.`)
            ) : (
              move('Add to watchlist', { onWatchlist: true }, `${title} is on the watchlist.`)
            )
          ) : (
            <>
              {!film.recommended && move('Recommend', { recommended: true }, `You recommended ${title}.`)}
              {move('Take off watchlist', { onWatchlist: false }, `${title} is off the watchlist.`)}
            </>
          )}
          {canRemove && (
            <button type="button" className="btn btn--link btn--small" aria-label={`Remove: ${title}`} onClick={onRemove}>
              Remove
            </button>
          )}
        </div>
        <button
          type="button"
          className="btn btn--link btn--small group-film__toggle"
          aria-expanded={showOpinions}
          aria-label={`What members think of ${title}`}
          onClick={() => setShowOpinions((o) => !o)}
        >
          What members think
        </button>
        {showOpinions && <Opinions groupId={groupId} movieId={id} />}
      </div>
    </li>
  );
}

/* Loaded only when opened: most cards are never expanded. */
function Opinions({ groupId, movieId }: { groupId: number; movieId: number }) {
  const opinions = useAsync(() => getOpinions(groupId, movieId), [groupId, movieId]);

  if (opinions.status === 'loading') {
    return (
      <p className="note" role="status">
        Loading opinions…
      </p>
    );
  }
  if (opinions.status === 'error') return <ErrorState message="Could not load opinions." onRetry={opinions.reload} />;
  if (opinions.data.length === 0) return <p className="note">No member has rated or reviewed it yet.</p>;

  return (
    <ul className="group-film__opinions">
      {opinions.data.map((o) => (
        <li key={o.person.username}>
          <p>
            <Link to={`/u/${o.person.username}`}>{o.person.displayName || o.person.username}</Link>
            {o.rating !== null && <span> rated it {o.rating} out of 10</span>}
          </p>
          {o.review && <SpoilerText text={o.review} hasSpoilers={o.hasSpoilers} about={`by ${o.person.displayName || o.person.username}`} />}
        </li>
      ))}
    </ul>
  );
}
