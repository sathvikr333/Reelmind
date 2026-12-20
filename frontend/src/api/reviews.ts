/*
  Reviews for a film.

  `submitReview` shows the rules the backend will enforce. They live here in
  the api layer on purpose: the real server must check them too (never trust
  the browser), and when it does, only the body of this function changes.
*/
import { MOCK_REVIEWS } from '../data/mockReviews';
import type { Review, ReviewDraft } from '../types/review';

export const MIN_REVIEW_LENGTH = 20;
export const MAX_REVIEW_LENGTH = 1000;

const LATENCY_MS = 450;
const SUBMIT_LATENCY_MS = 900;

export function getReviews(movieId: number): Promise<Review[]> {
  const reviews = MOCK_REVIEWS.filter((r) => r.movieId === movieId).sort((a, b) => b.postedOn.localeCompare(a.postedOn));
  return new Promise((resolve) => setTimeout(() => resolve(reviews), LATENCY_MS));
}

export class ReviewError extends Error {}

export function submitReview(movieId: number, draft: ReviewDraft, username: string): Promise<Review> {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      const body = draft.body.trim();
      if (draft.rating < 1 || draft.rating > 10) return reject(new ReviewError('Pick a rating from 1 to 10.'));
      if (body.length < MIN_REVIEW_LENGTH) return reject(new ReviewError(`Write at least ${MIN_REVIEW_LENGTH} characters.`));
      if (body.length > MAX_REVIEW_LENGTH) return reject(new ReviewError(`Keep it under ${MAX_REVIEW_LENGTH} characters.`));
      resolve({
        id: `mine-${Date.now()}`,
        movieId,
        username,
        rating: draft.rating,
        postedOn: new Date().toISOString().slice(0, 10),
        body,
        mine: true,
      });
    }, SUBMIT_LATENCY_MS);
  });
}
