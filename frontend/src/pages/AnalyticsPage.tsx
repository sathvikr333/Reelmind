import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { motion } from 'motion/react';
import { ApiError } from '../api/client';
import { posterUrl } from '../api/images';
import { getDiary, getStats } from '../api/users';
import { BarChart } from '../components/BarChart/BarChart';
import { ComingSoon } from '../components/ComingSoon/ComingSoon';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { WakingNotice } from '../components/ErrorState/WakingNotice';
import { FilterChip } from '../components/FilterChip/FilterChip';
import { Icon } from '../components/Icon';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { PosterFallback } from '../components/PosterFallback/PosterFallback';
import { useAuth } from '../context/authContext';
import { useAsync } from '../hooks/useAsync';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { formatRating } from '../utils/format';
import './AnalyticsPage.css';

const EASE = [0.16, 1, 0.3, 1] as const;
const shortMonth = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/* One statistic: a big number and a label. */
function Stat({ label, value, note, index }: { label: string; value: string; note?: string; index: number }) {
  return (
    <motion.div
      className="stat"
      initial={{ opacity: 0, y: 24, rotateX: 18 }}
      animate={{ opacity: 1, y: 0, rotateX: 0 }}
      transition={{ duration: 0.7, delay: index * 0.07, ease: EASE }}
    >
      <p className="stat__value">{value}</p>
      <p className="stat__label">{label}</p>
      {note && <p className="stat__note">{note}</p>}
    </motion.div>
  );
}

function Panel({ title, sub, wide, children }: { title: string; sub: string; wide?: boolean; children: React.ReactNode }) {
  return (
    <motion.article
      className={`panel${wide ? ' panel--wide' : ''}`}
      initial={{ opacity: 0, y: 40 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '-40px' }}
      transition={{ duration: 0.8, ease: EASE }}
    >
      <h2 className="panel__title">{title}</h2>
      <p className="panel__sub">{sub}</p>
      {children}
    </motion.article>
  );
}

/*
  Statistics for one member. /analytics shows yours (guests are asked to
  sign in); /u/:username/stats shows anyone's, since stats are public.
  Every number is computed by the database (GET /users/{username}/stats);
  this page only draws them.
*/
export function AnalyticsPage() {
  const { username: fromUrl } = useParams();
  const { user, checking, reconnecting, openAuth } = useAuth();
  const username = fromUrl ?? user?.name ?? null;
  useDocumentTitle(fromUrl ? `@${fromUrl} statistics` : 'Analytics');

  if (!username) {
    if (checking || reconnecting) return <section className="page analytics" aria-busy="true" />;
    return (
      <section className="page analytics">
        <PageHeader eyebrow="Analytics" title="Your year in film" />
        <div className="analytics__guest">
          <p>Sign in and log what you watch: your films, hours, genres and ratings appear here.</p>
          <button type="button" className="btn btn--primary" onClick={() => openAuth('login')}>
            Log in
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => openAuth('signup')}>
            Sign up
          </button>
        </div>
      </section>
    );
  }
  const isMe = user?.name.toLowerCase() === username.toLowerCase();
  return <Statistics key={username} username={username} isMe={isMe} />;
}

function Statistics({ username, isMe }: { username: string; isMe: boolean }) {
  const [year, setYear] = useState<number | undefined>(undefined);
  const viewer = useAuth().user?.id; // what you may see depends on who you are
  const stats = useAsync(() => getStats(username, year), [username, year, viewer]);
  // Years with entries come from the all-time answer, so the chips don't
  // shrink to one year after you pick it.
  const allTime = useAsync(() => getStats(username), [username, viewer]);
  const recent = useAsync(() => getDiary(username), [username, viewer]);

  const years = allTime.status === 'success' ? allTime.data.perYear.map((y) => y.year) : [];
  const whose = isMe ? 'Your' : `@${username}’s`;
  // Sections not shared with you come back as zeros: say so, don't draw them.
  const hidden = stats.status === 'success' ? stats.data.hidden : [];
  const watched = !hidden.includes('watched');
  const rated = !hidden.includes('ratings');
  const reviewed = !hidden.includes('reviews');
  const hiddenNames = [!watched && 'watched films and diary', !rated && 'ratings', !reviewed && 'reviews']
    .filter(Boolean)
    .join(', ');

  if (stats.status === 'error' && stats.error instanceof ApiError && stats.error.status === 404) {
    return (
      <ComingSoon eyebrow="404" title="No such member">
        <p>
          Nobody here goes by @{username}. <Link to="/">Back to home</Link>
        </p>
      </ComingSoon>
    );
  }

  return (
    <section className="page analytics">
      <PageHeader eyebrow="Analytics" title={year ? `${whose} ${year} in film` : `${whose} life in film`}>
        {!isMe && (
          <Link to={`/u/${username}`} className="btn btn--link">
            View profile
          </Link>
        )}
      </PageHeader>

      {years.length > 0 && (
        <div className="analytics__years" role="group" aria-label="Period">
          <FilterChip label="All time" active={year === undefined} onToggle={() => setYear(undefined)} />
          {years.map((y) => (
            <FilterChip key={y} label={String(y)} active={year === y} onToggle={() => setYear(year === y ? undefined : y)} />
          ))}
        </div>
      )}

      {stats.status === 'loading' && (
        <div className="analytics__stats" aria-busy="true">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="stat stat--skeleton" />
          ))}
          <WakingNotice />
        </div>
      )}

      {stats.status === 'error' && (
        <ErrorState
          message="Could not load the statistics."
          onRetry={() => {
            stats.reload();
            allTime.reload();
            recent.reload();
          }}
        />
      )}

      {hiddenNames && (
        <p className="analytics__note analytics__empty">
          Not shared with you by @{username}: {hiddenNames}.
        </p>
      )}

      {stats.status === 'success' && watched && rated && stats.data.diaryEntries === 0 && stats.data.ratingsCount === 0 && (
        <p className="analytics__note analytics__empty">
          {isMe ? (
            <>
              Nothing logged yet. Open a film and press <strong>Log a watch</strong>; your numbers fill in here.
            </>
          ) : (
            'Nothing logged yet.'
          )}
        </p>
      )}

      {stats.status === 'success' && (
        <>
          <div className="analytics__stats">
            {watched && (
              <>
                <Stat
                  index={0}
                  label="Films watched"
                  value={stats.data.filmsWatched.toLocaleString('en')}
                  note={`${stats.data.diaryEntries} diary entries`}
                />
                <Stat
                  index={1}
                  label="Hours watched"
                  value={(Math.round(stats.data.watchMinutes / 6) / 10).toLocaleString('en')}
                  note={
                    stats.data.entriesWithoutRuntime
                      ? `${stats.data.entriesWithoutRuntime} without a known runtime`
                      : undefined
                  }
                />
                <Stat index={2} label="Rewatches" value={String(stats.data.rewatches)} />
              </>
            )}
            {rated && (
              <Stat
                index={3}
                label="Average rating"
                value={formatRating(stats.data.averageRating)}
                note={stats.data.ratingsCount ? `from ${stats.data.ratingsCount} ratings` : 'no ratings yet'}
              />
            )}
            {reviewed && <Stat index={4} label="Reviews written" value={String(stats.data.reviewsCount)} />}
          </div>

          <div className="analytics__grid">
            {watched && (
              <Panel
                wide
                title="Watch activity"
                sub={year ? `Diary entries per month in ${year}` : 'Diary entries per month, last 12 months'}
              >
                <BarChart
                  data={stats.data.perMonth.map((m) => ({
                    label: shortMonth.format(new Date(`${m.month}-01`)),
                    value: m.entries,
                  }))}
                  unit="watches"
                  summary="Bar chart of diary entries per month."
                />
              </Panel>
            )}

            {watched && (
              <Panel title="Favourite genres" sub="Films per genre (a film counts in each of its genres)">
                {stats.data.topGenres.length ? (
                  <BarChart
                    orientation="horizontal"
                    data={stats.data.topGenres.map((g) => ({ label: g.genre, value: g.films }))}
                    unit="films"
                    summary="Bar chart of the most watched genres."
                  />
                ) : (
                  <p className="analytics__note">No genres yet.</p>
                )}
              </Panel>
            )}

            {rated && (
              <Panel title="How they rate" sub="Ratings from 1 to 10 (all time)">
                <BarChart
                  data={stats.data.ratingDistribution.map((n, i) => ({ label: String(i + 1), value: n }))}
                  unit="ratings"
                  summary="Bar chart of how many films got each rating."
                />
              </Panel>
            )}

            {watched && stats.data.perYear.length > 1 && !year && (
              <Panel title="By year" sub="Diary entries per year">
                <BarChart
                  data={[...stats.data.perYear].reverse().map((y) => ({ label: String(y.year), value: y.entries }))}
                  unit="watches"
                  summary="Bar chart of diary entries per year."
                />
              </Panel>
            )}

            {watched && (
              <Panel title="Recently watched" sub="The latest diary entries">
                {recent.status === 'error' ? (
                  <ErrorState message="Could not load the latest entries." onRetry={recent.reload} />
                ) : recent.status === 'success' && recent.data.items.length > 0 ? (
                  <ul className="recent">
                    {recent.data.items.slice(0, 6).map((entry) => (
                      <li key={entry.id}>
                        <Link to={`/movie/${entry.film.id}`} className="recent__row">
                          {entry.film.posterPath ? (
                            <img src={posterUrl(entry.film.posterPath, 'w185')} alt="" loading="lazy" width={40} height={60} />
                          ) : (
                            <span className="recent__fallback">
                              <PosterFallback title={entry.film.title} />
                            </span>
                          )}
                          <span className="recent__text">
                            <strong>{entry.film.title}</strong>
                            <small>
                              {entry.film.releaseYear ? `${entry.film.releaseYear} · ` : ''}watched {shortDate.format(new Date(entry.watchedOn))}
                              {entry.rewatch ? ' · rewatch' : ''}
                            </small>
                          </span>
                          {entry.rating !== null && (
                            <span className="recent__rating">
                              <Icon name="star" /> {entry.rating}
                            </span>
                          )}
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="analytics__note">{recent.status === 'loading' ? 'Loading…' : 'No diary entries yet.'}</p>
                )}
                <Link to={`/u/${username}`} className="btn btn--link analytics__more">
                  Full diary <Icon name="arrow-right" />
                </Link>
              </Panel>
            )}
          </div>
        </>
      )}
    </section>
  );
}
