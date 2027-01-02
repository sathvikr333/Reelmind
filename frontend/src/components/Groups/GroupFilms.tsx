import { useState } from 'react';
import { getGroupFilms, removeGroupFilm, shareFilm, voteOnFilm, type GroupFilmView } from '../../api/groups';
import { useToast } from '../../context/toastContext';
import { usePaged } from '../../hooks/usePaged';
import type { Group, GroupFilm, Vote } from '../../types/social';
import { latestQueue } from '../../utils/latestQueue';
import { ConfirmDialog } from '../ConfirmDialog/ConfirmDialog';
import { ErrorState } from '../ErrorState/ErrorState';
import { Icon } from '../Icon';
import { ShowMore } from '../ShowMore/ShowMore';
import { Loading } from '../Skeleton/Skeleton';
import { GroupFilmsSkeleton } from './GroupSkeletons';
import { AddFilmDialog } from './AddFilm';
import { errorText } from './errorText';
import { GroupFilmCard } from './GroupFilmCard';
import { useFocusTarget } from './useFocusTarget';
import './GroupFilms.css';

type Tally = Pick<GroupFilm, 'likes' | 'dislikes' | 'myVote'>;

/** The numbers as they will be once your waiting vote arrives. */
function withVote(film: GroupFilm, vote: Vote | null): GroupFilm {
  const moved = (side: Vote) => Number(vote === side) - Number(film.myVote === side);
  return { ...film, myVote: vote, likes: film.likes + moved('like'), dislikes: film.dislikes + moved('dislike') };
}

/* Votes show at once and are sent in order, so the last click wins. A failed
   one falls back to what the server last confirmed. */
function useVotes(groupId: number) {
  const toast = useToast();
  const [confirmed, setConfirmed] = useState(new Map<number, Tally>());
  const [wanted, setWanted] = useState(new Map<number, Vote | null>());
  // The last click per film, readable from inside the queue (not for rendering).
  const [latest] = useState(() => new Map<number, Vote | null>());

  const forget = <V,>(map: Map<number, V>, id: number) => {
    const next = new Map(map);
    next.delete(id);
    return next;
  };

  const [queue] = useState(() =>
    latestQueue<number, Vote | null>(
      async (movieId, value) => {
        const film = await voteOnFilm(groupId, movieId, value);
        setConfirmed((map) => new Map(map).set(movieId, { likes: film.likes, dislikes: film.dislikes, myVote: film.myVote }));
        if (latest.get(movieId) === value) setWanted((map) => forget(map, movieId));
      },
      (movieId) => {
        setWanted((map) => forget(map, movieId));
        toast.show({ kind: 'error', text: 'Your vote could not be saved. Please try again.' });
      },
    ),
  );

  return {
    shown(film: GroupFilm): GroupFilm {
      const movieId = film.film.id;
      const base = { ...film, ...confirmed.get(movieId) };
      return wanted.has(movieId) ? withVote(base, wanted.get(movieId) ?? null) : base;
    },
    vote(movieId: number, value: Vote | null) {
      latest.set(movieId, value);
      setWanted((map) => new Map(map).set(movieId, value));
      queue.push(movieId, value);
    },
    /** A newer copy of the film arrived: its numbers replace ours. */
    reset: (movieId: number) => setConfirmed((map) => forget(map, movieId)),
  };
}

export function GroupFilms({ group, view }: { group: Group; view: GroupFilmView }) {
  const paged = usePaged<GroupFilm>((cursor) => getGroupFilms(group.id, view, cursor), `${group.id}:${view}`);
  // What changed on this page: a newer copy of a film, or null once removed.
  const [local, setLocal] = useState(new Map<number, GroupFilm | null>());
  const votes = useVotes(group.id);
  const [busy, setBusy] = useState<number | null>(null);
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<GroupFilm | null>(null);
  const [heading, focusHeading] = useFocusTarget();
  const title = view === 'recommended' ? 'Recommended films' : 'Group watchlist';
  const manages = group.myRole === 'owner' || group.myRole === 'admin';
  const belongs = (film: GroupFilm) => (view === 'recommended' ? film.recommended : film.onWatchlist);

  const loaded = new Set(paged.items.map((f) => f.film.id));
  const added = [...local.values()].filter((f): f is GroupFilm => f !== null && !loaded.has(f.film.id));
  const films = [...added, ...paged.items.map((f) => (local.has(f.film.id) ? local.get(f.film.id)! : f))].filter(
    (f): f is GroupFilm => f !== null && belongs(f),
  );

  function keep(film: GroupFilm) {
    votes.reset(film.film.id);
    setLocal((map) => new Map(map).set(film.film.id, film));
  }

  // One message at a time about this list; the newest replaces the last.
  const say = (kind: 'success' | 'error', text: string) => toast.show({ kind, text, key: `group-films:${group.id}` });

  async function move(film: GroupFilm, change: { recommended?: boolean; onWatchlist?: boolean }, done: string) {
    if (busy !== null) return;
    setBusy(film.film.id);
    try {
      const result = await shareFilm(group.id, film.film.id, change);
      keep(result);
      say('success', done);
      if (!belongs(result)) focusHeading(); // the card is leaving this list
    } catch (e) {
      say('error', errorText(e, 'That didn’t work. Please try again.'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section>
      <div className="group-section__head">
        <h2 ref={heading} tabIndex={-1} className="group-section__title">
          {title}
        </h2>
        <button type="button" className="btn btn--primary btn--small" onClick={() => setAdding(true)}>
          <Icon name="plus" /> Add a film
        </button>
      </div>
      {paged.status === 'loading' && (
        <Loading what="films">
          <GroupFilmsSkeleton />
        </Loading>
      )}
      {paged.status === 'error' && <ErrorState message="Could not load the films." onRetry={paged.reload} />}
      {paged.status === 'success' && (
        <>
          {films.length === 0 && (
            <p className="note">
              {view === 'recommended' ? 'Nothing recommended yet. Add the first film.' : 'The group watchlist is empty.'}
            </p>
          )}
          <ul className="group-films">
            {films.map((film) => (
              <GroupFilmCard
                key={film.id}
                groupId={group.id}
                film={votes.shown(film)}
                view={view}
                busy={busy === film.film.id}
                canRemove={manages || film.mine}
                onVote={(value) => votes.vote(film.film.id, value)}
                onMove={(change, done) => move(film, change, done)}
                onRemove={() => setRemoving(film)}
              />
            ))}
          </ul>
          <ShowMore paged={paged} />
        </>
      )}
      <AddFilmDialog
        open={adding}
        onClose={() => setAdding(false)}
        groupId={group.id}
        view={view}
        onAdded={(film) => {
          keep(film);
          say('success', `Added ${film.film.title}.`);
          setAdding(false);
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        title={`Remove ${removing?.film.title}?`}
        confirmLabel="Remove film"
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          const movieId = removing!.film.id;
          await removeGroupFilm(group.id, movieId);
          setLocal((map) => new Map(map).set(movieId, null));
          say('success', `Removed ${removing!.film.title}.`);
          focusHeading();
        }}
      >
        <p>It leaves the recommendations and the watchlist of this group, along with its votes.</p>
      </ConfirmDialog>
    </section>
  );
}
