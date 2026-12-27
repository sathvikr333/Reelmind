import { useState, type KeyboardEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ApiError } from '../api/client';
import { posterUrl } from '../api/images';
import { block, getConnections } from '../api/people';
import {
  deleteDiaryEntry,
  getDiary,
  getProfile,
  getUserReviews,
  getUserWatchlist,
  WATCHLIST_LIMIT,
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
import { SpoilerText } from '../components/SpoilerText/SpoilerText';
import { StarRating } from '../components/StarRating/StarRating';
import { Tilt } from '../components/Tilt/Tilt';
import { useAuth } from '../context/authContext';
import { useAsync } from '../hooks/useAsync';
import { usePaged } from '../hooks/usePaged';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import type { Person } from '../types/social';
import type { DiaryEntry, FilmBrief, Page, Profile, ProfileSection, UserReview } from '../types/user';
import './UserPage.css';

const EASE = [0.16, 1, 0.3, 1] as const;
const joinedFormat = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' });
const monthFormat = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFormat = new Intl.DateTimeFormat('en', { day: 'numeric', timeZone: 'UTC' });
const weekdayFormat = new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: 'UTC' });
const dateFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric' });

const TABS: { id: ProfileSection; label: string }[] = [
  { id: 'watched', label: 'Diary' },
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
  const [chosen, setChosen] = useState<ProfileSection>('watched');
  const [removed, setRemoved] = useState(0); // diary entries deleted on this page
  const [confirmBlock, setConfirmBlock] = useState(false);
  const name = profile.displayName || profile.username;
  const counts = profile.counts;
  const tabs = TABS.filter((t) => profile.visible[t.id]);
  const tab = tabs.find((t) => t.id === chosen)?.id ?? tabs[0]?.id;

  const numbers = (
    [
      ['Films', counts.filmsWatched],
      ['Diary entries', counts.diaryEntries === null ? null : Math.max(0, counts.diaryEntries - removed)],
      ['Ratings', counts.ratings],
      ['Reviews', counts.reviews],
      ['Watchlist', counts.watchlist],
      ['Connections', counts.connections],
    ] as const
  ).filter((row): row is readonly [(typeof row)[0], number] => row[1] !== null);

  async function refresh() {
    try {
      const next = await getProfile(profile.username);
      if (next) setFresh(next);
    } catch {
      /* the button already shows the new state; a reload catches up */
    }
  }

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
            <Avatar name={name} src={profile.avatarUrl} size="100%" />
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
              <div className="user-tabs" role="tablist" aria-label="Profile sections" onKeyDown={arrows}>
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
                    {t.label}
                    {tab === t.id && <motion.span layoutId="user-tab-line" className="user-tabs__line" />}
                  </button>
                ))}
              </div>
              <div id="profile-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
                {tab === 'watched' && (
                  <Diary username={profile.username} isMe={isMe} onRemoved={() => setRemoved((n) => n + 1)} />
                )}
                {tab === 'reviews' && <Reviews username={profile.username} isMe={isMe} />}
                {tab === 'watchlist' && <Watchlist username={profile.username} />}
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

function Watchlist({ username }: { username: string }) {
  const films = useAsync(() => getUserWatchlist(username), [username]);

  if (films.status === 'loading') return <p className="user-note">Loading watchlist…</p>;
  if (films.status === 'error') {
    if (isPrivate(films.error)) return <Private username={username} what="watchlist" />;
    return <ErrorState message="Could not load the watchlist." onRetry={films.reload} />;
  }
  if (films.data.length === 0) return <p className="user-note">Nothing on the watchlist yet.</p>;
  return (
    <>
      <ul className="user-films">
        {films.data.map((movie) => (
          <li key={movie.id}>
            <MovieCard movie={movie} />
          </li>
        ))}
      </ul>
      {films.data.length === WATCHLIST_LIMIT && (
        <p className="user-note">Showing the {WATCHLIST_LIMIT} added most recently.</p>
      )}
    </>
  );
}

function Connections({ username }: { username: string }) {
  const { paged, closed } = useSection<Person>((cursor) => getConnections(username, cursor), username);

  if (paged.status === 'loading') return <p className="user-note">Loading connections…</p>;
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

function Poster({ film }: { film: FilmBrief }) {
  return film.posterPath ? (
    <img src={posterUrl(film.posterPath, 'w185')} alt="" loading="lazy" width={185} height={278} />
  ) : (
    <PosterFallback title={film.title} year={film.releaseYear ? String(film.releaseYear) : null} />
  );
}

function Diary({ username, isMe, onRemoved }: { username: string; isMe: boolean; onRemoved: () => void }) {
  const { paged, closed } = useSection<DiaryEntry>((cursor) => getDiary(username, cursor), username);
  const [gone, setGone] = useState<Set<number>>(new Set());
  const [error, setError] = useState('');

  if (paged.status === 'loading') return <p className="user-note">Loading diary…</p>;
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
    if (!window.confirm(`Remove ${entry.film.title} (${entry.watchedOn}) from your diary?`)) return;
    setError('');
    try {
      await deleteDiaryEntry(entry.id);
      setGone((prev) => new Set(prev).add(entry.id));
      onRemoved();
      document.getElementById('tab-watched')?.focus(); // the row, and its button, are gone
    } catch {
      setError('Could not delete it. Please try again.');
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
      {error && (
        <p className="user-note user-note--error" role="alert">
          {error}
        </p>
      )}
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

  if (paged.status === 'loading') return <p className="user-note">Loading reviews…</p>;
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
