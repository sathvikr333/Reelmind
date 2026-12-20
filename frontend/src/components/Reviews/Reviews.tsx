import { useEffect, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { getReviews, MAX_REVIEW_LENGTH, MIN_REVIEW_LENGTH, ReviewError, submitReview } from '../../api/reviews';
import { useAsync } from '../../hooks/useAsync';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import type { Review } from '../../types/review';
import { Icon } from '../Icon';
import { StarRating } from '../StarRating/StarRating';
import './Reviews.css';

const dateFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric' });

type Status = 'idle' | 'submitting' | 'success';

interface ReviewsProps {
  movieId: number;
  movieTitle: string;
}

/*
  The reviews block of a film page: summary, the "write a review" form, and
  the list. Sample reviews come from the api layer; the ones you write are kept
  in this browser (localStorage) until a real backend can store them.
*/
export function Reviews({ movieId, movieTitle }: ReviewsProps) {
  const sample = useAsync(() => getReviews(movieId), [movieId]);
  const [allMine, setAllMine] = useLocalStorage<Review[]>('reelmind.myReviews', []);
  const [profile] = useLocalStorage<{ username?: string }>('reelmind.profile', {});
  const username = profile.username || 'film_obsessed';

  const mine = allMine.find((r) => r.movieId === movieId);

  // Form state. `touched` stops errors from showing before you try to submit.
  const [rating, setRating] = useState(mine?.rating ?? 0);
  const [body, setBody] = useState(mine?.body ?? '');
  const [touched, setTouched] = useState(false);
  const [status, setStatus] = useState<Status>('idle');
  const [serverError, setServerError] = useState('');

  // After a successful post, hide the confirmation after a few seconds.
  useEffect(() => {
    if (status !== 'success') return;
    const timer = setTimeout(() => setStatus('idle'), 4500);
    return () => clearTimeout(timer);
  }, [status]);

  const trimmed = body.trim();
  const ratingError = rating === 0 ? 'Choose a rating.' : '';
  const bodyError =
    trimmed.length < MIN_REVIEW_LENGTH ? `Write at least ${MIN_REVIEW_LENGTH} characters (${trimmed.length} so far).` : '';
  const showErrors = touched && (ratingError || bodyError);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    setServerError('');
    if (ratingError || bodyError) return;

    setStatus('submitting');
    try {
      const review = await submitReview(movieId, { rating, body }, username);
      // One review per user per film (the database has UNIQUE (user_id, movie_id)),
      // so posting again replaces the earlier one.
      setAllMine((previous) => [review, ...previous.filter((r) => r.movieId !== movieId)]);
      setStatus('success');
      setTouched(false);
    } catch (error) {
      setServerError(error instanceof ReviewError ? error.message : 'Something went wrong. Please try again.');
      setStatus('idle');
    }
  }

  function handleDelete() {
    setAllMine((previous) => previous.filter((r) => r.movieId !== movieId));
    setRating(0);
    setBody('');
    setStatus('idle');
  }

  const everyone: Review[] = [...(mine ? [mine] : []), ...(sample.status === 'success' ? sample.data : [])];
  const average = everyone.length ? everyone.reduce((sum, r) => sum + r.rating, 0) / everyone.length : 0;

  return (
    <section className="reviews-block" aria-labelledby="reviews-title">
      <header className="reviews-block__head">
        <h2 id="reviews-title">Reviews</h2>
        {everyone.length > 0 && (
          <p className="reviews-block__summary">
            <span className="reviews-block__avg">{average.toFixed(1)}</span>
            <span>
              average from {everyone.length} {everyone.length === 1 ? 'review' : 'reviews'}
            </span>
          </p>
        )}
      </header>

      <form className="review-form" onSubmit={handleSubmit} noValidate>
        <h3>{mine ? 'Update your review' : `Review ${movieTitle}`}</h3>

        <div className="review-form__field">
          <span className="review-form__label" id="rating-label">
            Your rating
          </span>
          <StarRating value={rating} onChange={setRating} label="Your rating" />
          {touched && ratingError && <em role="alert">{ratingError}</em>}
        </div>

        <label className="review-form__field">
          <span className="review-form__label">Your review</span>
          <textarea
            rows={4}
            value={body}
            maxLength={MAX_REVIEW_LENGTH}
            onChange={(event) => setBody(event.target.value)}
            onBlur={() => body && setTouched(true)}
            placeholder="What stayed with you? Keep it spoiler-light."
            aria-invalid={touched && bodyError ? true : undefined}
          />
          <small>
            {body.length}/{MAX_REVIEW_LENGTH}
          </small>
          {touched && bodyError && <em role="alert">{bodyError}</em>}
        </label>

        {serverError && !showErrors && <p className="review-form__error" role="alert">{serverError}</p>}

        <div className="review-form__actions">
          <button type="submit" className="btn btn--primary" disabled={status === 'submitting'}>
            {status === 'submitting' ? (
              <>
                <span className="spinner" aria-hidden="true" /> Posting…
              </>
            ) : mine ? (
              'Update review'
            ) : (
              'Post review'
            )}
          </button>
          {mine && (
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
                <Icon name="check" /> Review posted
              </motion.p>
            )}
          </AnimatePresence>
        </div>
      </form>

      {sample.status === 'loading' && <p className="reviews-block__note">Loading reviews…</p>}
      {sample.status === 'error' && <p className="reviews-block__note">Could not load reviews.</p>}
      {sample.status === 'success' && everyone.length === 0 && (
        <p className="reviews-block__note">No reviews yet. Be the first.</p>
      )}

      <ul className="review-list">
        <AnimatePresence initial={false}>
          {everyone.map((review) => (
            <motion.li
              key={review.id}
              layout
              className={`review${review.mine ? ' review--mine' : ''}`}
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
                  {review.mine && <span className="review__badge">You</span>}
                  <time dateTime={review.postedOn}>{dateFormat.format(new Date(review.postedOn))}</time>
                </p>
                <StarRating value={review.rating} />
                <p className="review__body">{review.body}</p>
              </div>
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
    </section>
  );
}
