import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { posterUrl } from '../api/images';
import { deleteDiaryEntry, getDiary, getProfile, getUserReviews } from '../api/users';
import { ComingSoon } from '../components/ComingSoon/ComingSoon';
import { Icon } from '../components/Icon';
import { PosterFallback } from '../components/PosterFallback/PosterFallback';
import { StarRating } from '../components/StarRating/StarRating';
import { Tilt } from '../components/Tilt/Tilt';
import { useAuth } from '../context/authContext';
import { useAsync } from '../hooks/useAsync';
import type { DiaryEntry, FilmBrief, Page, Profile, UserReview } from '../types/user';
import './UserPage.css';

const EASE = [0.16, 1, 0.3, 1] as const;
const joinedFormat = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' });
const monthFormat = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFormat = new Intl.DateTimeFormat('en', { day: 'numeric', timeZone: 'UTC' });
const weekdayFormat = new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: 'UTC' });
const dateFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric' });

type Tab = 'diary' | 'reviews';

/*
  A public profile, like a Letterboxd page: who they are, their numbers,
  their diary (every watch, newest first, grouped by month) and their
  reviews. Anyone can read it; only the owner gets delete buttons, and the
  server checks that again anyway.
*/
export function UserPage() {
  const { username = '' } = useParams();
  const profile = useAsync(() => getProfile(username), [username]);

  if (profile.status === 'loading') {
    return (
      <section className="page user-page" aria-busy="true">
        <div className="user-hero user-hero--skeleton" />
      </section>
    );
  }
  if (profile.status === 'error') {
    return (
      <ComingSoon eyebrow="Offline" title="Couldn’t load profile">
        <p>Check that the backend is running, then reload.</p>
      </ComingSoon>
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
  return <ProfileView key={profile.data.username} profile={profile.data} />;
}

function ProfileView({ profile }: { profile: Profile }) {
  const { user } = useAuth();
  const isMe = user?.name.toLowerCase() === profile.username.toLowerCase();
  const [tab, setTab] = useState<Tab>('diary');
  const [removed, setRemoved] = useState(0); // diary entries deleted on this page
  const name = profile.displayName || profile.username;
  const counts = profile.counts;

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
            {name.slice(0, 2).toUpperCase()}
          </motion.div>
        </Tilt>
        <motion.div
          className="user-hero__text"
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, ease: EASE, delay: 0.1 }}
        >
          <p className="user-hero__eyebrow">Member since {joinedFormat.format(new Date(profile.joined))}</p>
          <h1 className="user-hero__name">{name}</h1>
          <p className="user-hero__handle">@{profile.username}</p>
          {profile.bio && <p className="user-hero__bio">{profile.bio}</p>}
          <div className="user-hero__links">
            <Link className="btn btn--ghost" to={`/u/${profile.username}/stats`}>
              <Icon name="chart" /> Statistics
            </Link>
            {isMe && (
              <Link className="btn btn--link" to="/profile">
                Edit profile
              </Link>
            )}
          </div>
        </motion.div>
      </header>

      <dl className="user-counts">
        {[
          ['Films', counts.filmsWatched],
          ['Diary entries', Math.max(0, counts.diaryEntries - removed)],
          ['Ratings', counts.ratings],
          ['Reviews', counts.reviews],
          ['Watchlist', counts.watchlist],
        ].map(([label, value], i) => (
          <motion.div
            key={label}
            initial={{ opacity: 0, y: 18, rotateX: 20 }}
            animate={{ opacity: 1, y: 0, rotateX: 0 }}
            transition={{ duration: 0.6, ease: EASE, delay: 0.15 + i * 0.06 }}
          >
            <dt>{label}</dt>
            <dd>{Number(value).toLocaleString('en')}</dd>
          </motion.div>
        ))}
      </dl>

      <div className="user-tabs" role="tablist" aria-label="Profile sections">
        {(['diary', 'reviews'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className="user-tabs__tab"
            onClick={() => setTab(t)}
          >
            {t === 'diary' ? 'Diary' : 'Reviews'}
            {tab === t && <motion.span layoutId="user-tab-line" className="user-tabs__line" />}
          </button>
        ))}
      </div>

      {tab === 'diary' ? (
        <Diary username={profile.username} isMe={isMe} onRemoved={() => setRemoved((n) => n + 1)} />
      ) : (
        <Reviews username={profile.username} />
      )}
    </section>
  );
}

/** First page from useAsync, later pages appended by "Show more". */
function usePaged<T>(load: (cursor?: string | null) => Promise<Page<T>>, key: string) {
  const first = useAsync(() => load(), [key]);
  const [more, setMore] = useState<{ key: string; items: T[]; next: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const extra = more?.key === key ? more : null;
  const items = first.status === 'success' ? [...first.data.items, ...(extra?.items ?? [])] : [];
  const next = extra ? extra.next : first.status === 'success' ? first.data.nextCursor : null;

  async function loadMore() {
    if (!next) return;
    setLoading(true);
    setFailed(false);
    try {
      const page = await load(next);
      setMore({ key, items: [...(extra?.items ?? []), ...page.items], next: page.nextCursor });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  return { status: first.status, items, next, loading, failed, loadMore };
}

function ShowMore({ paged }: { paged: { next: string | null; loading: boolean; failed: boolean; loadMore: () => void } }) {
  if (!paged.next) return null;
  return (
    <div className="user-more">
      <button type="button" className="btn btn--ghost" disabled={paged.loading} onClick={paged.loadMore}>
        {paged.loading ? 'Loading…' : 'Show more'}
      </button>
      {paged.failed && <span role="alert">Couldn’t load more. Try again.</span>}
    </div>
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
  const paged = usePaged<DiaryEntry>((cursor) => getDiary(username, cursor), username);
  const [gone, setGone] = useState<Set<number>>(new Set());
  const [error, setError] = useState('');

  if (paged.status === 'loading') return <p className="user-note">Loading diary…</p>;
  if (paged.status === 'error') return <p className="user-note">Could not load the diary.</p>;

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

function Reviews({ username }: { username: string }) {
  const paged = usePaged<UserReview>((cursor) => getUserReviews(username, cursor), username);

  if (paged.status === 'loading') return <p className="user-note">Loading reviews…</p>;
  if (paged.status === 'error') return <p className="user-note">Could not load reviews.</p>;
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
              <p className="user-review__body">{review.body}</p>
            </div>
          </motion.li>
        ))}
      </ul>
      <ShowMore paged={paged} />
    </>
  );
}
