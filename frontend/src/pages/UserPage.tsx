import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ApiError, getSessionUserId } from '../api/client';
import { posterUrl } from '../api/images';
import { block, getConnections } from '../api/people';
import { announceActivity, putBack, UndoError } from '../api/undo';
import {
  deleteDiaryEntry,
  getDiary,
  getProfile,
  getUserRatings,
  getUserReviews,
  getUserWatchlist,
} from '../api/users';
import { Avatar } from '../components/Avatar/Avatar';
import { ComingSoon } from '../components/ComingSoon/ComingSoon';
import { ConfirmDialog } from '../components/ConfirmDialog/ConfirmDialog';
import { ConnectButton } from '../components/ConnectButton/ConnectButton';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { WakingNotice } from '../components/ErrorState/WakingNotice';
import { Icon } from '../components/Icon';
import { MovieCard } from '../components/MovieCard/MovieCard';
import { PersonRow } from '../components/PersonRow/PersonRow';
import { PosterFallback } from '../components/PosterFallback/PosterFallback';
import { ShowMore } from '../components/ShowMore/ShowMore';
import { FilmGridSkeleton, Line, Loading, Paragraph, PeopleSkeleton } from '../components/Skeleton/Skeleton';
import { SpoilerText } from '../components/SpoilerText/SpoilerText';
import { StarRating } from '../components/StarRating/StarRating';
import { Tilt } from '../components/Tilt/Tilt';
import { useAuth } from '../context/authContext';
import { useToast } from '../context/toastContext';
import { useWatchlist } from '../context/watchlistContext';
import { useActivityChange } from '../hooks/useActivityChange';
import { useAsync } from '../hooks/useAsync';
import { usePaged } from '../hooks/usePaged';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useUndoToast } from '../hooks/useUndoToast';
import type { Movie } from '../types/movie';
import type { Person } from '../types/social';
import type { DiaryEntry, FilmBrief, Page, Profile, ProfileSection, UserRating, UserReview } from '../types/user';
import './UserPage.css';

const EASE = [0.16, 1, 0.3, 1] as const;
const joinedFormat = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' });
const monthFormat = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFormat = new Intl.DateTimeFormat('en', { day: 'numeric', timeZone: 'UTC' });
const weekdayFormat = new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: 'UTC' });
const dateFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric' });

const TABS: { id: ProfileSection; label: string }[] = [
  { id: 'watched', label: 'Diary' },
  { id: 'ratings', label: 'Ratings' },
  { id: 'reviews', label: 'Reviews' },
  { id: 'watchlist', label: 'Watchlist' },
  { id: 'connections', label: 'Connections' },
];

const isPrivate = (error: unknown) => error instanceof ApiError && error.code === 'private';

/*
  A member's profile: who they are, and whichever sections they share with you
  (the server decides; see backend/app/privacy.py). Only the owner gets delete
  buttons, and the server checks that again anyway.
*/
export function UserPage() {
  const { username = '' } = useParams();
  const { user, checking } = useAuth();
  // What you may see depends on who you are, so wait until that is known.
  const profile = useAsync(
    () => (checking ? new Promise<never>(() => {}) : getProfile(username)),
    [username, user?.id, checking],
  );
  const [blocked, setBlocked] = useState<string | null>(null);

  useDocumentTitle(profile.status === 'success' ? (profile.data ? `@${profile.data.username}` : 'Not found') : null);

  // Tied to the viewer: someone else signing in here hasn't blocked anyone.
  const viewing = `${user?.id}:${username}`;
  if (blocked === viewing) {
    return (
      <ComingSoon eyebrow="Blocked" title="Profile unavailable">
        <p role="status">
          You blocked @{username}. You can undo this in <Link to="/settings/privacy">privacy settings</Link>.
        </p>
      </ComingSoon>
    );
  }
  if (profile.status === 'loading') {
    return (
      <section className="page user-page" aria-busy="true">
        <div className="user-hero user-hero--skeleton" />
        <WakingNotice />
      </section>
    );
  }
  if (profile.status === 'error') {
    return (
      <section className="page user-page">
        <ErrorState message="Could not load this profile." onRetry={profile.reload} />
      </section>
    );
  }
  if (!profile.data) {
    return (
      <ComingSoon eyebrow="404" title="No such member">
        <p>
          Nobody here goes by @{username}. <Link to="/">Back to home</Link>
        </p>
      </ComingSoon>
    );
  }
  return (
    <ProfileView
      key={`${profile.data.username}:${user?.id ?? 'guest'}`}
      initial={profile.data}
      onBlocked={() => setBlocked(viewing)}
    />
  );
}

function ProfileView({ initial, onBlocked }: { initial: Profile; onBlocked: () => void }) {
  const { user, openAuth } = useAuth();
  // Connecting changes what you may see. Fetched again quietly, so the page
  // (and keyboard focus) stays where it is.
  const [fresh, setFresh] = useState<Profile | null>(null);
  const profile = fresh ?? initial;
  const isMe = user?.name.toLowerCase() === profile.username.toLowerCase();
  // In the address, so Back from a film returns to the tab you left.
  const [search, setSearch] = useSearchParams();
  const chosen = search.get('tab');
  const setChosen = (id: ProfileSection) => setSearch({ tab: id }, { replace: true, preventScrollReset: true });
  const refreshes = useRef(0);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const name = profile.displayName || profile.username;
  const counts = profile.counts;
  const tabs = TABS.filter((t) => profile.visible[t.id]);
  const tab = tabs.find((t) => t.id === chosen)?.id ?? tabs[0]?.id;

  // On a phone the tabs scroll sideways: bring the open one into view.
  // (scrollIntoView could move the whole page as well.)
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = stripRef.current;
    const button = document.getElementById(`tab-${tab}`);
    if (strip && button) strip.scrollLeft = button.offsetLeft - strip.offsetLeft - 24;
  }, [tab]);

  const numbers = (
    [
      ['Films', counts.filmsWatched],
      ['Diary entries', counts.diaryEntries],
      ['Ratings', counts.ratings],
      ['Reviews', counts.reviews],
      ['Watchlist', counts.watchlist],
      ['Connections', counts.connections],
    ] as const
  ).filter((row): row is readonly [(typeof row)[0], number] => row[1] !== null);

  async function refresh() {
    const mine = ++refreshes.current;
    try {
      const next = await getProfile(profile.username);
      if (next && mine === refreshes.current) setFresh(next);
    } catch {
      /* the button already shows the new state; a reload catches up */
    }
  }

  // A diary entry or review went or came back: the numbers above are the
  // server's to count (a second watch is an entry, but not another film).
  useActivityChange(() => {
    if (isMe) void refresh();
  });

  // Left and right arrows move between tabs, as tab lists do.
  function arrows(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    const next = tabs[(tabs.findIndex((t) => t.id === tab) + step + tabs.length) % tabs.length];
    setChosen(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  }

  return (
    <section className="page user-page">
      <header className="user-hero">
        <Tilt className="user-hero__avatar-wrap" degrees={14}>
          <motion.div
            className="user-hero__avatar"
            aria-hidden="true"
            initial={{ opacity: 0, rotateY: -30, scale: 0.9 }}
            animate={{ opacity: 1, rotateY: 0, scale: 1 }}
            transition={{ duration: 0.9, ease: EASE }}
          >
            <Avatar name={name} src={profile.avatarUrl} size="100%" eager />
          </motion.div>
        </Tilt>
        <motion.div
          className="user-hero__text"
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, ease: EASE, delay: 0.1 }}
        >
          <p className="user-hero__eyebrow">
            {profile.joined ? `Member since ${joinedFormat.format(new Date(profile.joined))}` : 'Member'}
          </p>
          <h1 className="user-hero__name">{name}</h1>
          <p className="user-hero__handle">@{profile.username}</p>
          {profile.bio && <p className="user-hero__bio">{profile.bio}</p>}
          <div className="user-hero__links">
            {!profile.restricted && (
              <Link className="btn btn--ghost" to={`/u/${profile.username}/stats`}>
                <Icon name="chart" /> Statistics
              </Link>
            )}
            {isMe && (
              <Link className="btn btn--link" to="/profile">
                Edit profile
              </Link>
            )}
            {!isMe && !user && (
              <button type="button" className="btn btn--ghost" onClick={() => openAuth('login')}>
                Sign in to connect
              </button>
            )}
            {!isMe && user && profile.relationship && (
              <>
                <ConnectButton
                  username={profile.username}
                  relationship={profile.relationship}
                  canConnect={profile.canConnect}
                  onChange={() => void refresh()}
                />
                <button type="button" className="btn btn--link user-hero__block" onClick={() => setConfirmBlock(true)}>
                  Block
                </button>
              </>
            )}
          </div>
        </motion.div>
      </header>

      <ConfirmDialog
        open={confirmBlock}
        title={`Block @${profile.username}?`}
        confirmLabel="Block"
        onClose={() => setConfirmBlock(false)}
        onConfirm={async () => {
          await block(profile.username);
          onBlocked();
        }}
      >
        <p>
          Neither of you will see the other. Any connection or request between you ends. You can unblock them later in
          Settings.
        </p>
      </ConfirmDialog>

      {profile.restricted ? (
        <div className="user-private">
          <Icon name="lock" />
          <h2>This profile is private</h2>
          <p>Only their name and picture are shown.</p>
        </div>
      ) : (
        <>
          {numbers.length > 0 && (
            <dl className="user-counts">
              {numbers.map(([label, value], i) => (
                <motion.div
                  key={label}
                  initial={{ opacity: 0, y: 18, rotateX: 20 }}
                  animate={{ opacity: 1, y: 0, rotateX: 0 }}
                  transition={{ duration: 0.6, ease: EASE, delay: 0.15 + i * 0.06 }}
                >
                  <dt>{label}</dt>
                  <dd>{value.toLocaleString('en')}</dd>
                </motion.div>
              ))}
            </dl>
          )}

          {!tab ? (
            <p className="user-note">@{profile.username} doesn’t share any part of their profile with you.</p>
          ) : (
            <>
              <div ref={stripRef} className="user-tabs" role="tablist" aria-label="Profile sections" onKeyDown={arrows}>
                {tabs.map((t) => (
                  <button
                    key={t.id}
                    id={`tab-${t.id}`}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.id}
                    aria-controls="profile-panel"
                    tabIndex={tab === t.id ? 0 : -1}
                    className="user-tabs__tab"
                    onClick={() => setChosen(t.id)}
                  >
                    {isMe && (t.id === 'ratings' || t.id === 'reviews') ? `My ${t.label.toLowerCase()}` : t.label}
                    {tab === t.id && <motion.span layoutId="user-tab-line" className="user-tabs__line" />}
                  </button>
                ))}
              </div>
              <div id="profile-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
                {tab === 'watched' && (
                  <Diary username={profile.username} isMe={isMe} />
                )}
                {tab === 'ratings' && <Ratings username={profile.username} isMe={isMe} />}
                {tab === 'reviews' && <Reviews username={profile.username} isMe={isMe} />}
                {tab === 'watchlist' && (isMe ? <MyWatchlist /> : <Watchlist username={profile.username} />)}
                {tab === 'connections' && <Connections username={profile.username} />}
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

/** A paged list that may have been closed since the profile loaded (403 "private"). */
function useSection<T>(load: (cursor?: string | null) => Promise<Page<T>>, key: string) {
  const [closed, setClosed] = useState(false);
  const paged = usePaged<T>(
    (cursor) =>
      load(cursor).catch((error: unknown) => {
        if (!isPrivate(error)) throw error;
        setClosed(true);
        return { items: [], nextCursor: null };
      }),
    key,
  );
  return { paged, closed };
}

function Private({ username, what }: { username: string; what: string }) {
  return (
    <p className="user-note">
      @{username} keeps their {what} private.
    </p>
  );
}

/** Your own list is already in memory, and follows the buttons on the cards. */
function MyWatchlist() {
  const { movies, status, retry } = useWatchlist();
  if (status === 'loading') return <LoadingFilms what="watchlist" />;
  if (status === 'error') return <ErrorState message="Could not load the watchlist." onRetry={retry} />;
  if (!movies?.length) return <p className="user-note">Nothing on the watchlist yet.</p>;
  return <FilmGrid films={movies} />;
}

function FilmGrid({ films }: { films: Movie[] }) {
  return (
    <ul className="film-grid">
      {films.map((movie) => (
        <li key={movie.id}>
          <MovieCard movie={movie} />
        </li>
      ))}
    </ul>
  );
}

function Watchlist({ username }: { username: string }) {
  const { paged, closed } = useSection<Movie>((cursor) => getUserWatchlist(username, cursor), username);

  if (paged.status === 'loading') return <LoadingFilms what="watchlist" />;
  if (paged.status === 'error') return <ErrorState message="Could not load the watchlist." onRetry={paged.reload} />;
  if (closed) return <Private username={username} what="watchlist" />;
  if (paged.items.length === 0) return <p className="user-note">Nothing on the watchlist yet.</p>;
  // If they add a film while you read, the next page repeats one: show it once.
  const films = [...new Map(paged.items.map((movie) => [movie.id, movie])).values()];
  return (
    <>
      <FilmGrid films={films} />
      <ShowMore paged={paged} />
    </>
  );
}

function LoadingFilms({ what }: { what: string }) {
  return (
    <Loading what={what}>
      <FilmGridSkeleton />
    </Loading>
  );
}

function LoadingDiary() {
  return (
    <Loading what="diary">
      <div className="diary">
        <div>
          <div className="diary__month-title">
            <Line width={150} />
          </div>
          <div className="diary__list">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="diary__entry">
                <span className="diary__day">
                  <strong>
                    <Line width={28} />
                  </strong>
                  <small>
                    <Line width={24} />
                  </small>
                </span>
                <span className="diary__film">
                  <span className="diary__poster" />
                  <span className="diary__text skeleton-fill">
                    <Line width="55%" />
                    <Line width={48} />
                  </span>
                </span>
                <span className="diary__rating">
                  <Line width={56} />
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Loading>
  );
}

function LoadingReviews() {
  return (
    <Loading what="reviews">
      <div className="user-reviews">
        {[0, 1, 2].map((i) => (
          <div key={i} className="user-review">
            <span className="user-review__poster" />
            <div className="user-review__main skeleton-fill">
              <Line width="45%" />
              <div className="user-review__meta">
                <Line width="60%" />
              </div>
              <Paragraph />
            </div>
          </div>
        ))}
      </div>
    </Loading>
  );
}

function Ratings({ username, isMe }: { username: string; isMe: boolean }) {
  const { paged, closed } = useSection<UserRating>((cursor) => getUserRatings(username, cursor), username);

  if (paged.status === 'loading') return <LoadingFilms what="ratings" />;
  if (paged.status === 'error') return <ErrorState message="Could not load ratings." onRetry={paged.reload} />;
  if (closed) return <Private username={username} what="ratings" />;
  if (paged.items.length === 0) {
    return (
      <p className="user-note">
        {isMe ? 'No ratings yet. Open any film and choose how many stars it gets.' : 'No ratings yet.'}
      </p>
    );
  }
  return (
    <>
      <ul className="film-grid">
        {paged.items.map(({ film, rating, ratedOn }) => (
          <li key={film.id} className="user-rating">
            <Link to={`/movie/${film.id}`} className="user-rating__link">
              <span className="user-rating__poster">
                <Poster film={film} size="w342" />
              </span>
              <strong className="user-rating__title">{film.title}</strong>
            </Link>
            <p className="user-rating__meta">
              <StarRating value={rating} />
              {film.releaseYear && <span>{film.releaseYear}</span>}
            </p>
            <p className="user-rating__date">
              Rated <time dateTime={ratedOn}>{dateFormat.format(new Date(ratedOn))}</time>
            </p>
          </li>
        ))}
      </ul>
      <ShowMore paged={paged} />
    </>
  );
}

function Connections({ username }: { username: string }) {
  const { paged, closed } = useSection<Person>((cursor) => getConnections(username, cursor), username);

  if (paged.status === 'loading') {
    return (
      <Loading what="connections">
        <div className="user-people">
          <PeopleSkeleton />
        </div>
      </Loading>
    );
  }
  if (paged.status === 'error') return <ErrorState message="Could not load connections." onRetry={paged.reload} />;
  if (closed) return <Private username={username} what="connections" />;
  if (paged.items.length === 0) return <p className="user-note">No connections to show.</p>;
  return (
    <>
      <ul className="user-people">
        {paged.items.map((person) => (
          <li key={person.username}>
            <PersonRow person={person} />
          </li>
        ))}
      </ul>
      <ShowMore paged={paged} />
    </>
  );
}

function Poster({ film, size = 'w185' }: { film: FilmBrief; size?: 'w185' | 'w342' }) {
  return film.posterPath ? (
    <img src={posterUrl(film.posterPath, size)} alt="" loading="lazy" width={185} height={278} />
  ) : (
    <PosterFallback title={film.title} year={film.releaseYear ? String(film.releaseYear) : null} />
  );
}

function Diary({ username, isMe }: { username: string; isMe: boolean }) {
  const { paged, closed } = useSection<DiaryEntry>((cursor) => getDiary(username, cursor), username);
  const [gone, setGone] = useState<Set<number>>(new Set());
  const [removing, setRemoving] = useState<number | null>(null);
  const toast = useToast();
  const offerUndo = useUndoToast();

  useActivityChange(({ what, kind, id }) => {
    if (!isMe || kind !== 'diary') return;
    const hide = (hidden: boolean) =>
      setGone((prev) => new Set(hidden ? [...prev, id] : [...prev].filter((other) => other !== id)));
    if (what === 'removed') hide(true);
    else if (what === 'added' && gone.has(id)) hide(false); // in its old place, as it was
    else {
      // Not on this list (it was deleted before you came back here): fetch it.
      setGone(new Set());
      paged.reload();
    }
  });

  if (paged.status === 'loading') return <LoadingDiary />;
  if (paged.status === 'error') return <ErrorState message="Could not load the diary." onRetry={paged.reload} />;

  if (closed) return <Private username={username} what="diary" />;

  const entries = paged.items.filter((e) => !gone.has(e.id));
  if (entries.length === 0) {
    return (
      <p className="user-note">
        {isMe ? 'Nothing logged yet. Open any film and press “Log a watch”.' : 'No films logged yet.'}
      </p>
    );
  }

  async function remove(entry: DiaryEntry) {
    if (removing !== null) return;
    const owner = getSessionUserId();
    const key = `diary-entry:${entry.id}`;
    const { title } = entry.film;
    const about = { kind: 'diary', id: entry.id, movieId: entry.film.id } as const;
    setRemoving(entry.id);
    try {
      const undoId = await deleteDiaryEntry(entry.id);
      if (getSessionUserId() !== owner) return;
      announceActivity({ what: 'removed', ...about });
      document.getElementById('tab-watched')?.focus(); // the row, and its button, are gone
      offerUndo({
        key,
        text: `${title} removed from your diary.`,
        done: `${title} is back in your diary.`,
        undo: undoId ? () => restore(undoId) : undefined,
      });
    } catch {
      if (getSessionUserId() === owner) {
        toast.show({ kind: 'error', key, text: `${title} could not be removed from your diary. Please try again.` });
      }
    } finally {
      setRemoving(null);
    }

    async function restore(undoId: string) {
      try {
        await putBack(undoId);
      } catch (error) {
        if (error instanceof UndoError && !error.canRetry) announceActivity({ what: 'check', ...about });
        throw error;
      }
      announceActivity({ what: 'added', ...about });
    }
  }

  // Group by month: "March 2026" -> entries.
  const months: { label: string; entries: DiaryEntry[] }[] = [];
  for (const entry of entries) {
    const label = monthFormat.format(new Date(entry.watchedOn));
    const last = months[months.length - 1];
    if (last?.label === label) last.entries.push(entry);
    else months.push({ label, entries: [entry] });
  }

  return (
    <div className="diary">
      {months.map((month) => (
        <section key={month.label} className="diary__month">
          <h2 className="diary__month-title">{month.label}</h2>
          <ol className="diary__list">
            <AnimatePresence initial={false}>
              {month.entries.map((entry) => {
                const day = new Date(entry.watchedOn);
                return (
                  <motion.li
                    key={entry.id}
                    layout
                    className="diary__entry"
                    initial={{ opacity: 0, x: -16 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.4, ease: EASE }}
                  >
                    <time className="diary__day" dateTime={entry.watchedOn}>
                      <strong>{dayFormat.format(day)}</strong>
                      <small>{weekdayFormat.format(day)}</small>
                    </time>
                    <Link to={`/movie/${entry.film.id}`} className="diary__film">
                      <span className="diary__poster">
                        <Poster film={entry.film} />
                      </span>
                      <span className="diary__text">
                        <strong>{entry.film.title}</strong>
                        <small>
                          {entry.film.releaseYear ?? ''}
                          {entry.rewatch && <span className="diary__rewatch">Rewatch</span>}
                        </small>
                      </span>
                    </Link>
                    <span className="diary__rating">{entry.rating !== null && <StarRating value={entry.rating} />}</span>
                    {isMe && (
                      <button
                        type="button"
                        className="diary__delete"
                        aria-disabled={removing !== null || undefined}
                        aria-label={`Remove ${entry.film.title} on ${entry.watchedOn} from your diary`}
                        onClick={() => remove(entry)}
                      >
                        <Icon name="close" />
                      </button>
                    )}
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ol>
        </section>
      ))}
      <ShowMore paged={paged} />
    </div>
  );
}

function Reviews({ username, isMe }: { username: string; isMe: boolean }) {
  const { paged, closed } = useSection<UserReview>((cursor) => getUserReviews(username, cursor), username);
  // Deleted on a film page, and put back while you are here.
  useActivityChange((change) => {
    if (isMe && change.kind === 'review') paged.reload();
  });

  if (paged.status === 'loading') return <LoadingReviews />;
  if (paged.status === 'error') return <ErrorState message="Could not load reviews." onRetry={paged.reload} />;
  if (closed) return <Private username={username} what="reviews" />;
  if (paged.items.length === 0) return <p className="user-note">No reviews yet.</p>;

  return (
    <>
      <ul className="user-reviews">
        {paged.items.map((review, i) => (
          <motion.li
            key={review.id}
            className="user-review"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: EASE, delay: Math.min(i, 8) * 0.04 }}
          >
            <Link to={`/movie/${review.film.id}`} className="user-review__poster" aria-hidden="true" tabIndex={-1}>
              <Poster film={review.film} />
            </Link>
            <div className="user-review__main">
              <p className="user-review__head">
                <Link to={`/movie/${review.film.id}`}>{review.film.title}</Link>
                {review.film.releaseYear && <span>{review.film.releaseYear}</span>}
              </p>
              <p className="user-review__meta">
                {review.rating !== null && <StarRating value={review.rating} />}
                <time dateTime={review.postedOn}>{dateFormat.format(new Date(review.postedOn))}</time>
                {review.edited && <em>edited</em>}
              </p>
              <SpoilerText
                className="user-review__body"
                text={review.body}
                about={`of ${review.film.title}`}
                hasSpoilers={review.hasSpoilers && !isMe}
              />
            </div>
          </motion.li>
        ))}
      </ul>
      <ShowMore paged={paged} />
    </>
  );
}
