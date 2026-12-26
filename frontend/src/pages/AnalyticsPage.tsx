import { Link } from 'react-router-dom';
import { motion } from 'motion/react';
import { getAnalytics } from '../api/analytics';
import { posterUrl } from '../api/images';
import { BarChart } from '../components/BarChart/BarChart';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { Icon } from '../components/Icon';
import { useWatchlist } from '../context/watchlistContext';
import { useAsync } from '../hooks/useAsync';
import { joinMeta, releaseYear } from '../utils/format';
import './AnalyticsPage.css';

const dateFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short' });
const formatDate = (iso: string) => dateFormat.format(new Date(iso));

/* One statistic: a big number and a label. */
function Stat({ label, value, note, index }: { label: string; value: string; note?: string; index: number }) {
  return (
    <motion.div
      className="stat"
      initial={{ opacity: 0, y: 24, rotateX: 18 }}
      animate={{ opacity: 1, y: 0, rotateX: 0 }}
      transition={{ duration: 0.7, delay: index * 0.07, ease: [0.16, 1, 0.3, 1] }}
    >
      <p className="stat__value">{value}</p>
      <p className="stat__label">{label}</p>
      {note && <p className="stat__note">{note}</p>}
    </motion.div>
  );
}

export function AnalyticsPage() {
  const { ids } = useWatchlist();
  const analytics = useAsync(getAnalytics, []);

  return (
    <section className="page analytics">
      <PageHeader eyebrow="Analytics" title="Your year in film" />

      {analytics.status === 'loading' && (
        <div className="analytics__stats" aria-busy="true">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="stat stat--skeleton" />
          ))}
        </div>
      )}

      {analytics.status === 'error' && <p className="analytics__note">Could not load your statistics.</p>}

      {analytics.status === 'success' && (
        <>
          <div className="analytics__stats">
            <Stat index={0} label="Films watched" value={String(analytics.data.filmsWatched)} note={`${analytics.data.totalWatches} watches with rewatches`} />
            <Stat index={1} label="Hours watched" value={String(analytics.data.hoursWatched)} />
            <Stat index={2} label="Average rating" value={`${analytics.data.averageRating}`} note="out of 10" />
            <Stat index={3} label="On your watchlist" value={String(ids.length)} />
            <Stat index={4} label="Reviews written" value={String(analytics.data.reviewsWritten)} />
          </div>

          <div className="analytics__grid">
            <motion.article
              className="panel panel--wide"
              initial={{ opacity: 0, y: 40 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: '-40px' }}
              transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
            >
              <h2 className="panel__title">Watch activity</h2>
              <p className="panel__sub">Films logged per month in {analytics.data.year}</p>
              <BarChart
                data={analytics.data.monthly.map((m) => ({ label: m.label, value: m.count }))}
                unit="films"
                summary={`Bar chart of films watched per month in ${analytics.data.year}.`}
              />
            </motion.article>

            <motion.article
              className="panel"
              initial={{ opacity: 0, y: 40 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: '-40px' }}
              transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
            >
              <h2 className="panel__title">Favourite genres</h2>
              <p className="panel__sub">Across everything you logged</p>
              <BarChart
                orientation="horizontal"
                data={analytics.data.topGenres.map((g) => ({ label: g.genre, value: g.count }))}
                unit="watches"
                summary="Bar chart of your most watched genres."
              />
            </motion.article>

            <motion.article
              className="panel"
              initial={{ opacity: 0, y: 40 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: '-40px' }}
              transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
            >
              <h2 className="panel__title">Recently watched</h2>
              <p className="panel__sub">Your latest diary entries</p>
              <ul className="recent">
                {analytics.data.recent.map((entry) => (
                  <li key={`${entry.movie.id}-${entry.watchedOn}`}>
                    <Link to={`/movie/${entry.movie.id}`} className="recent__row">
                      <img src={posterUrl(entry.movie.posterPath, 'w185')} alt="" loading="lazy" />
                      <span className="recent__text">
                        <strong>{entry.movie.title}</strong>
                        <small>
                          {joinMeta([releaseYear(entry.movie), `watched ${formatDate(entry.watchedOn)}`])}
                        </small>
                      </span>
                      <span className="recent__rating">
                        <Icon name="star" /> {entry.rating}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </motion.article>

            <motion.article
              className="panel panel--wide"
              initial={{ opacity: 0, y: 40 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: '-40px' }}
              transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
            >
              <h2 className="panel__title">Your reviews</h2>
              <p className="panel__sub">{analytics.data.reviews.length} written</p>
              <ul className="reviews">
                {analytics.data.reviews.map((review) => (
                  <li key={review.movieId} className="reviews__item">
                    <Link to={`/movie/${review.movie.id}`} className="reviews__film">
                      {review.movie.title}
                    </Link>
                    <span className="reviews__meta">
                      <Icon name="star" /> {review.rating}/10 · {formatDate(review.postedOn)}
                    </span>
                    <p>{review.body}</p>
                  </li>
                ))}
              </ul>
            </motion.article>
          </div>
        </>
      )}
    </section>
  );
}
