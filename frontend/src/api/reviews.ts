/*
  Reviews, ratings and reactions (backend/app/routers/reviews.py, ratings.py).

  Reading reviews needs no account; everything that writes needs one (the
  access token is added by client.ts). The server checks every rule again
  (length, 1-10, "only your own review"): the limits here only give faster
  feedback in the form.
*/
import type { CommunityStats } from '../types/movie';
import type { MyFilmState, Reaction, Review, ReviewPage } from '../types/review';
import { API_URL, ApiError, apiGet, apiRequest } from './client';
import { toStats, type MovieStatsDto } from './movies';

export const MAX_REVIEW_LENGTH = 5000; // same as REVIEW_MAX_LENGTH in backend/app/models.py
export const REVIEWS_PAGE_SIZE = 10;

interface ReviewDto {
  id: number;
  movie_id: number;
  body: string;
  created_at: string;
  updated_at: string;
  username: string;
  author_rating: number | null;
  author_avatar_url?: string | null;
  has_spoilers?: boolean;
}

function toReview(dto: ReviewDto): Review {
  return {
    id: dto.id,
    movieId: dto.movie_id,
    username: dto.username,
    avatarUrl: dto.author_avatar_url ? API_URL + dto.author_avatar_url : null,
    rating: dto.author_rating,
    postedOn: dto.created_at,
    edited: dto.updated_at !== dto.created_at,
    body: dto.body,
    hasSpoilers: dto.has_spoilers ?? false,
  };
}

export async function getReviews(movieId: number, cursor?: string | null): Promise<ReviewPage> {
  const page = await apiGet<{ items: ReviewDto[]; next_cursor: string | null; total: number }>(
    `/movies/${movieId}/reviews`,
    { limit: REVIEWS_PAGE_SIZE, cursor },
  );
  return { reviews: page.items.map(toReview), nextCursor: page.next_cursor, total: page.total };
}

export class ReviewError extends Error {}

/** Turn an API failure into a sentence for the form. */
function reviewError(error: unknown): ReviewError {
  if (error instanceof ApiError) {
    if (error.status === 409 || error.status === 403) return new ReviewError(error.message);
    if (error.status === 422) return new ReviewError(`Write between 1 and ${MAX_REVIEW_LENGTH} characters.`);
    if (error.status === 401) return new ReviewError('Please sign in again.');
  }
  return new ReviewError('Could not save your review. Check your connection and try again.');
}

async function sendReview(path: string, method: 'POST' | 'PATCH', body: string, hasSpoilers: boolean): Promise<Review> {
  try {
    return toReview(await apiRequest<ReviewDto>(path, { method, body: { body, has_spoilers: hasSpoilers } }));
  } catch (error) {
    throw reviewError(error);
  }
}

export function createReview(movieId: number, body: string, hasSpoilers = false): Promise<Review> {
  return sendReview(`/movies/${movieId}/reviews`, 'POST', body, hasSpoilers);
}

export function updateReview(reviewId: number, body: string, hasSpoilers = false): Promise<Review> {
  return sendReview(`/reviews/${reviewId}`, 'PATCH', body, hasSpoilers);
}

export async function deleteReview(reviewId: number): Promise<void> {
  try {
    await apiRequest<void>(`/reviews/${reviewId}`, { method: 'DELETE' });
  } catch (error) {
    throw reviewError(error);
  }
}

// ---- ratings and reactions: each answer is the film's updated numbers ----

async function stats(path: string, method: 'PUT' | 'DELETE', body?: object): Promise<CommunityStats> {
  const dto = await apiRequest<MovieStatsDto>(path, { method, body });
  return toStats(dto);
}

export const rateMovie = (movieId: number, rating: number) => stats(`/movies/${movieId}/rating`, 'PUT', { rating });
export const clearRating = (movieId: number) => stats(`/movies/${movieId}/rating`, 'DELETE');
export const reactToMovie = (movieId: number, value: Reaction) =>
  stats(`/movies/${movieId}/reaction`, 'PUT', { value });
export const clearReaction = (movieId: number) => stats(`/movies/${movieId}/reaction`, 'DELETE');

export async function getMyFilmState(movieId: number): Promise<MyFilmState> {
  const dto = await apiRequest<{
    rating: number | null;
    reaction: Reaction | null;
    review: ReviewDto | null;
    times_watched: number;
    last_watched_on: string | null;
  }>(`/movies/${movieId}/me`);
  return {
    rating: dto.rating,
    reaction: dto.reaction,
    review: dto.review ? toReview(dto.review) : null,
    timesWatched: dto.times_watched,
    lastWatchedOn: dto.last_watched_on,
  };
}

/** counts[0] = how many 1s ... counts[9] = how many 10s. */
export async function getRatingHistogram(movieId: number): Promise<number[]> {
  return (await apiRequest<{ counts: number[] }>(`/movies/${movieId}/ratings`)).counts;
}
