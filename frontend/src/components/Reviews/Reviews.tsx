import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { getRatingHistogram, getReviews, MAX_REVIEW_LENGTH, ReviewError } from '../../api/reviews';
import type { FilmActivity } from '../../hooks/useFilmActivity';
import { useAsync } from '../../hooks/useAsync';
import type { Review } from '../../types/review';
import { formatRating } from '../../utils/format';
import { Icon } from '../Icon';
import { StarRating } from '../StarRating/StarRating';
import './Reviews.css';

const dateFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric' });

interface ReviewsProps {
  movieId: number;
  movieTitle: string;
  activity: FilmActivity;
}

/*
  The community block of a film page: ReelMind's average and score spread,
  your rating, your review, and everyone's reviews (10 at a time, "Show
  more" asks the server for the next page with its cursor).
*/
export function Reviews({ movieId, movieTitle, activity }: ReviewsProps) {
  const { stats, mine } = activity;
  const histogram = useAsync(() => getRatingHistogram(movieId), [movieId, stats.ratingCount, stats.ratingAvg]);

  return (
    <section id="reviews" className="reviews-block" aria-labelledby="reviews-title" tabIndex={-1}>
      <header className="reviews-block__head">
        <h2 id="reviews-title">Ratings &amp; reviews</h2>
        <p className="reviews-block__summary">
          {stats.ratingCount > 0 ? (
            <>
              <span className="reviews-block__avg">{formatRating(stats.ratingAvg)}</span>
              <span>
                ReelMind average from {stats.ratingCount.toLocaleString('en')}{' '}
                {stats.ratingCount === 1 ? 'rating' : 'ratings'}
              </span>
            </>
          ) : (
            <span>No ReelMind ratings yet</span>
          )}
        </p>
      </header>

      {stats.ratingCount > 0 && histogram.status === 'success' && <Histogram counts={histogram.data} />}

      <div className="review-form">
        <div className="review-form__field">
          <span className="review-form__label" id="rating-label">
            Your rating
          </span>
          {activity.signedIn ? (
            <div className="review-form__rating">
              <StarRating value={mine?.rating ?? 0} onChange={activity.rate} label="Your rating" />
              {mine?.rating && (
                <button type="button" className="btn btn--link" onClick={() => activity.rate(null)}>
                  Clear
                </button>
              )}
            </div>
          ) : (
            <p className="review-form__guest">
              <button type="button" className="btn btn--primary" onClick={activity.askToSignIn}>
                Sign in
              </button>
              <span>to rate, like and review {movieTitle}.</span>
            </p>
          )}
          {activity.error && <em role="alert">{activity.error}</em>}
        </div>

        {/* key: a fresh form when your review appears/disappears or the film changes. */}
        {activity.signedIn && mine && <ReviewForm key={`${movieId}:${mine.review?.id ?? 'new'}`} activity={activity} />}
      </div>

      <ReviewList key={movieId} movieId={movieId} activity={activity} />
    </section>
  );
}

function Histogram({ counts }: { counts: number[] }) {
  const most = Math.max(1, ...counts);
  return (
    <ol className="histogram" aria-label="How people rated it, from 1 to 10">
      {counts.map((n, i) => (
        <li key={i} title={`${i + 1}/10: ${n}`}>
          <span className="histogram__bar" style={{ '--h': `${(n / most) * 100}%` } as CSSProperties} />
          <span className="histogram__label">{i + 1}</span>
          <span className="sr-only">
            {i + 1} out of 10: {n} {n === 1 ? 'person' : 'people'}
          </span>
        </li>
      ))}
    </ol>
  );
}

type Status = 'idle' | 'submitting' | 'success';

function ReviewForm({ activity }: { activity: FilmActivity }) {
  const existing = activity.mine?.review ?? null;
  const [body, setBody] = useState(existing?.body ?? '');
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState('');

  useEffect(() => {
    if (status !== 'success') return;
    const timer = setTimeout(() => setStatus('idle'), 4500);
    return () => clearTimeout(timer);
  }, [status]);

  const trimmed = body.trim();
  const unchanged = existing !== null && trimmed === existing.body;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!trimmed) {
      setError('Write something first.');
      return;
    }
    setError('');
    setStatus('submitting');
    try {
      await activity.saveReview(trimmed);
      setStatus('success');
    } catch (err) {
      setError(err instanceof ReviewError ? err.message : 'Something went wrong. Please try again.');
      setStatus('idle');
    }
  }

  async function handleDelete() {
    if (!window.confirm('Delete your review? This can’t be undone.')) return;
    setError('');
    try {
      await activity.removeReview();
    } catch (err) {
      setError(err instanceof ReviewError ? err.message : 'Could not delete it. Please try again.');
    }
  }

  return (
    <form className="review-form__review" onSubmit={handleSubmit} noValidate>
      <label className="review-form__field">
        <span className="review-form__label">{existing ? 'Your review' : 'Write a review'}</span>
        <textarea
          id="review-body"
          rows={4}
          value={body}
          maxLength={MAX_REVIEW_LENGTH}
          onChange={(event) => setBody(event.target.value)}
          placeholder="What stayed with you? Keep it spoiler-light."
          aria-invalid={error ? true : undefined}
        />
        <small>
          {body.length.toLocaleString('en')}/{MAX_REVIEW_LENGTH.toLocaleString('en')}
        </small>
      </label>

      {error && (
        <p className="review-form__error" role="alert">
          {error}
        </p>
      )}

      <div className="review-form__actions">
        <button type="submit" className="btn btn--primary" disabled={status === 'submitting' || unchanged}>
          {status === 'submitting' ? (
            <>
              <span className="spinner" aria-hidden="true" /> Saving…
            </>
          ) : existing ? (
            'Save changes'
          ) : (
            'Post review'
          )}
        </button>
        {existing && (
          <button type="button" className="btn btn--link" onClick={handleDelete}>
            Delete my review
          </button>
        )}
        <AnimatePresence>
          {status === 'success' && (
            <motion.p
              className="review-form__success"
              role="status"
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0 }}
            >
              <Icon name="check" /> Saved
            </motion.p>
          )}
        </AnimatePresence>
      </div>
    </form>
  );
}

interface Loaded {
  reviews: Review[];
  nextCursor: string | null;
}

function ReviewList({ movieId, activity }: { movieId: number; activity: FilmActivity }) {
  const first = useAsync(() => getReviews(movieId), [movieId]);
  const [more, setMore] = useState<Loaded | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);

  if (first.status === 'loading') return <p className="reviews-block__note">Loading reviews…</p>;
  if (first.status === 'error') return <p className="reviews-block__note">Could not load reviews.</p>;

  const fetched = [...first.data.reviews, ...(more?.reviews ?? [])];
  const nextCursor = more ? more.nextCursor : first.data.nextCursor;

  // Your own review always shows first and up to date (also right after you
  // post or edit it); the server's copy of it is left out of the rest.
  const mine = activity.mine?.review ?? null;
  const me = activity.username;
  const others = fetched.filter((r) => r.username !== me && r.id !== mine?.id);
  const shown = mine ? [{ ...mine, rating: activity.mine?.rating ?? null }, ...others] : others;

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const page = await getReviews(movieId, nextCursor);
      setMore((prev) => ({ reviews: [...(prev?.reviews ?? []), ...page.reviews], nextCursor: page.nextCursor }));
    } catch {
      setMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  }

  if (shown.length === 0) return <p className="reviews-block__note">No reviews yet. Be the first.</p>;

  return (
    <>
      <ul className="review-list">
        <AnimatePresence initial={false}>
          {shown.map((review) => {
            const isMine = review.id === mine?.id;
            return (
              <motion.li
                key={review.id}
                layout
                className={`review${isMine ? ' review--mine' : ''}`}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96 }}
                transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
              >
                <div className="review__avatar" aria-hidden="true">
                  {review.username.slice(0, 2).toUpperCase()}
                </div>
                <div className="review__main">
                  <p className="review__who">
                    <strong>{review.username}</strong>
                    {isMine && <span className="review__badge">You</span>}
                    <time dateTime={review.postedOn}>{dateFormat.format(new Date(review.postedOn))}</time>
                    {review.edited && <span className="review__edited">edited</span>}
                  </p>
                  {review.rating !== null && <StarRating value={review.rating} />}
                  <p className="review__body">{review.body}</p>
                </div>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
      {nextCursor && (
        <div className="review-list__more">
          <button type="button" className="btn btn--ghost" onClick={loadMore} disabled={loadingMore}>
            {loadingMore ? 'Loading…' : 'Show more reviews'}
          </button>
          {moreError && <span role="alert">Couldn’t load more. Try again.</span>}
        </div>
      )}
    </>
  );
}
