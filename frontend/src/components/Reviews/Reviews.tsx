import { useState, type CSSProperties, type FormEvent, type MouseEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Link } from 'react-router-dom';
import { getRatingHistogram, getReviews, MAX_REVIEW_LENGTH, ReviewError } from '../../api/reviews';
import { useFeatures } from '../../context/featuresContext';
import type { FilmActivity } from '../../hooks/useFilmActivity';
import { useAsync } from '../../hooks/useAsync';
import type { Review } from '../../types/review';
import { formatRating } from '../../utils/format';
import { atMost, lengthOf } from '../../utils/rules';
import { Avatar } from '../Avatar/Avatar';
import { ErrorState } from '../ErrorState/ErrorState';
import { FieldError } from '../Field/Field';
import { Box, Line, Loading, Paragraph } from '../Skeleton/Skeleton';
import { SpoilerText } from '../SpoilerText/SpoilerText';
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
  const { features } = useFeatures();
  const histogram = useAsync(() => getRatingHistogram(movieId), [movieId, stats.ratingCount, stats.ratingAvg]);
  // Your own rating asks for new numbers: the old bars stay until they arrive.
  const [bars, setBars] = useState<number[] | null>(null);
  if (histogram.status === 'success' && histogram.data !== bars) setBars(histogram.data);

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

      {stats.ratingCount > 0 && bars && <Histogram counts={bars} />}
      {/* The first time there is nothing to show yet: keep its place. */}
      {stats.ratingCount > 0 && !bars && histogram.status === 'loading' && <div className="histogram" aria-hidden="true" />}
      {stats.ratingCount > 0 && histogram.status === 'error' && (
        <ErrorState message="Could not load the score spread." onRetry={histogram.reload} />
      )}

      <div className="review-form">
        <div className="review-form__field">
          <span className="review-form__label" id="rating-label">
            Your rating
          </span>
          {activity.signedIn ? (
            <div className="review-form__rating">
              <StarRating value={mine?.rating ?? 0} onChange={activity.rate} label="Your rating" disabled={!mine} />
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
          {activity.mineError && (
            <ErrorState message="Couldn’t load your rating and review." onRetry={activity.retryMine} />
          )}
        </div>

        {/* key: a fresh form for another film or another person. */}
        {activity.signedIn && mine && features.reviews && (
          <ReviewForm key={`${movieId}:${activity.username}`} activity={activity} />
        )}
        {!features.reviews && (
          <p className="reviews-block__note">Writing reviews is switched off at the moment. You can still read them.</p>
        )}
      </div>

      {/* key: another viewer starts from their own list, never the previous one's. */}
      <ReviewList key={`${movieId}:${activity.username ?? 'guest'}`} movieId={movieId} activity={activity} />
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

type Status = 'idle' | 'submitting' | 'deleting';

function ReviewForm({ activity }: { activity: FilmActivity }) {
  const existing = activity.mine?.review ?? null;
  const [body, setBody] = useState(existing?.body ?? '');
  const [hasSpoilers, setHasSpoilers] = useState(existing?.hasSpoilers ?? false);
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState('');

  // A deleted review that Undo brought back: show it again, unless you have
  // started writing a new one. (After posting, the box already has the text.)
  const [shownId, setShownId] = useState(existing?.id);
  if (existing?.id !== shownId) {
    setShownId(existing?.id);
    if (existing && !body.trim()) {
      setBody(existing.body);
      setHasSpoilers(existing.hasSpoilers);
    }
  }

  const trimmed = body.trim();
  const unchanged = existing !== null && trimmed === existing.body && hasSpoilers === existing.hasSpoilers;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (status !== 'idle') return;
    const wrong = trimmed ? atMost(trimmed, MAX_REVIEW_LENGTH) : 'Write something first.';
    if (wrong) {
      setError(wrong);
      document.getElementById('review-body')?.focus();
      return;
    }
    setError('');
    setStatus('submitting');
    try {
      await activity.saveReview(trimmed, hasSpoilers);
    } catch (err) {
      setError(err instanceof ReviewError ? err.message : 'Something went wrong. Please try again.');
    }
    setStatus('idle');
  }

  async function handleDelete(event: MouseEvent<HTMLButtonElement>) {
    if (status !== 'idle') return;
    setError('');
    setStatus('deleting');
    const button = event.currentTarget;
    // No "are you sure?": the message that follows has an Undo.
    if (await activity.removeReview()) {
      setBody('');
      setHasSpoilers(false);
      // The button is gone: keep the keyboard here, unless you moved on.
      const at = document.activeElement;
      if (at === button || at === document.body) document.getElementById('reviews')?.focus({ preventScroll: true });
    }
    setStatus('idle');
  }

  return (
    <form className="review-form__review" onSubmit={handleSubmit} noValidate>
      <label className="review-form__field">
        <span className="review-form__label">{existing ? 'Your review' : 'Write a review'}</span>
        <textarea
          id="review-body"
          rows={4}
          value={body}
          onChange={(event) => {
            setBody(event.target.value);
            setError('');
          }}
          placeholder="What stayed with you? Keep it spoiler-light."
          aria-invalid={error ? true : undefined}
          aria-describedby="review-count review-error"
        />
        <small id="review-count">
          {lengthOf(body).toLocaleString('en')}/{MAX_REVIEW_LENGTH.toLocaleString('en')}
        </small>
      </label>

      <label className="review-form__spoilers">
        <input type="checkbox" checked={hasSpoilers} onChange={(e) => setHasSpoilers(e.target.checked)} />
        <span>Contains spoilers</span>
      </label>

      <FieldError id="review-error">{error}</FieldError>

      <div className="review-form__actions">
        <button type="submit" className="btn btn--primary" disabled={status !== 'idle' || unchanged}>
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
          <button
            type="button"
            className="btn btn--link"
            aria-disabled={status !== 'idle' || undefined}
            onClick={handleDelete}
          >
            {status === 'deleting' ? 'Deleting…' : 'Delete my review'}
          </button>
        )}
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

  if (first.status === 'loading') {
    return (
      <Loading what="reviews">
        <div className="review-list">
          {[0, 1, 2].map((i) => (
            <div key={i} className="review">
              <Box width={44} height={44} round />
              <div className="review__main skeleton-fill">
                <div className="review__who">
                  <Line width="45%" />
                </div>
                <Line width={170} />
                <div className="review__body">
                  <Paragraph />
                </div>
              </div>
            </div>
          ))}
        </div>
      </Loading>
    );
  }
  if (first.status === 'error') return <ErrorState message="Could not load reviews." onRetry={first.reload} />;

  const fetched = [...first.data.reviews, ...(more?.reviews ?? [])];
  const nextCursor = more ? more.nextCursor : first.data.nextCursor;

  // Your own review always shows first and up to date (also right after you
  // post or edit it); the server's copy of it is left out of the rest.
  const mine = activity.mine?.review ?? null;
  const me = activity.username;
  // (If your own state didn't load, keep the server's copy of your review.)
  const others = fetched.filter((r) => !(activity.mine && r.username === me) && r.id !== mine?.id);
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
                {/* Same destination as the name, so keyboard users get it once. */}
                <Link to={`/u/${review.username}`} tabIndex={-1} aria-hidden="true">
                  <Avatar name={review.username} src={review.avatarUrl} size={44} className="review__avatar" />
                </Link>
                <div className="review__main">
                  <p className="review__who">
                    <Link to={`/u/${review.username}`} className="review__name">
                      <strong>{review.username}</strong>
                    </Link>
                    {isMine && <span className="review__badge">You</span>}
                    <time dateTime={review.postedOn}>{dateFormat.format(new Date(review.postedOn))}</time>
                    {review.edited && <span className="review__edited">edited</span>}
                    {review.hasSpoilers && <span className="review__edited">spoilers</span>}
                  </p>
                  {review.rating !== null && <StarRating value={review.rating} />}
                  {/* Your own review holds no surprises for you. */}
                  <SpoilerText
                    className="review__body"
                    text={review.body}
                    hasSpoilers={review.hasSpoilers && !isMine}
                    about={`by ${review.username}`}
                  />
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
