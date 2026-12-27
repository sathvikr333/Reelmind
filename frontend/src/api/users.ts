/*
  Profiles, the diary and statistics. Everything here is public to read
  (like a Letterboxd profile); writing (log a watch, edit your profile)
  needs a signed-in user, and the server only lets you change your own.
*/
import type { Movie } from '../types/movie';
import type { DiaryEntry, FilmBrief, Page, Profile, ProfileSection, Stats, UserRating, UserReview } from '../types/user';
import type { Relationship } from '../types/social';
import { toSessionUser, type SessionUser } from './auth';
import { API_URL, ApiError, apiGet, apiRequest, type AuthResponse } from './client';
import { toMovie, type MovieDto } from './movies';

export interface FilmBriefDto {
  id: number;
  title: string;
  release_year: number | null;
  poster_path: string | null;
  runtime_minutes: number | null;
}

export const toFilm = (dto: FilmBriefDto): FilmBrief => ({
  id: dto.id,
  title: dto.title,
  releaseYear: dto.release_year,
  posterPath: dto.poster_path,
  runtimeMinutes: dto.runtime_minutes,
});

interface ProfileDto {
  username: string;
  display_name: string | null;
  bio: string | null;
  avatar_url?: string | null;
  joined: string | null;
  counts: {
    films_watched: number | null;
    diary_entries: number | null;
    ratings: number | null;
    reviews: number | null;
    watchlist: number | null;
    connections?: number | null;
  };
  restricted?: boolean;
  visible?: Partial<Record<ProfileSection, boolean>>;
  relationship?: Relationship | null;
  can_connect?: boolean;
}

/** A profile, or undefined when there's no such user (404). */
export async function getProfile(username: string): Promise<Profile | undefined> {
  try {
    const dto = await apiGet<ProfileDto>(`/users/${encodeURIComponent(username)}`);
    const c = dto.counts;
    return {
      username: dto.username,
      displayName: dto.display_name,
      avatarUrl: dto.avatar_url ? API_URL + dto.avatar_url : null,
      bio: dto.bio,
      joined: dto.joined,
      counts: {
        filmsWatched: c.films_watched,
        diaryEntries: c.diary_entries,
        ratings: c.ratings,
        reviews: c.reviews,
        watchlist: c.watchlist,
        connections: c.connections ?? null,
      },
      restricted: dto.restricted ?? false,
      visible: dto.visible ?? {},
      relationship: dto.relationship ?? null,
      canConnect: dto.can_connect ?? false,
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return undefined;
    throw error;
  }
}

/** The server said no, with a reason meant for the person at the keyboard. */
export class ProfileError extends Error {
  readonly field: 'username' | null;

  constructor(message: string, field: 'username' | null = null) {
    super(message);
    this.field = field;
  }
}

/** Change your username, display name and/or bio ("" clears the last two).
    Returns you as the server saved it, which may be tidier than what was typed. */
export async function updateProfile(changes: {
  username?: string;
  displayName?: string;
  bio?: string;
}): Promise<SessionUser> {
  const body: Record<string, string> = {};
  if (changes.username !== undefined) body.username = changes.username;
  if (changes.displayName !== undefined) body.display_name = changes.displayName;
  if (changes.bio !== undefined) body.bio = changes.bio;
  try {
    return toSessionUser(await apiRequest<AuthResponse['user']>('/users/me', { method: 'PATCH', body }));
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) throw new ProfileError('That username is taken.', 'username');
    if (error instanceof ApiError && error.status === 429) {
      throw new ProfileError('Too many username changes or tries today. Try again tomorrow.', 'username');
    }
    if (error instanceof ApiError && error.status === 422) throw new ProfileError('Please check what you typed.');
    throw new ProfileError('Could not save. Check your connection and try again.');
  }
}

const WATCHLIST_PAGE = 30;

/** Someone's watchlist, most recently added first. This route counts films
    instead of handing out a cursor, so here the "cursor" is that number. */
export async function getUserWatchlist(username: string, cursor?: string | null): Promise<Page<Movie>> {
  const offset = Number(cursor ?? 0);
  // One more than we show: if it is there, there is a next page.
  const films = await apiGet<MovieDto[]>(`/users/${encodeURIComponent(username)}/watchlist`, {
    limit: WATCHLIST_PAGE + 1,
    offset,
  });
  return {
    items: films.slice(0, WATCHLIST_PAGE).map(toMovie),
    nextCursor: films.length > WATCHLIST_PAGE ? String(offset + WATCHLIST_PAGE) : null,
  };
}

/** The films someone rated, most recently rated first. */
export async function getUserRatings(username: string, cursor?: string | null): Promise<Page<UserRating>> {
  const page = await apiGet<{
    items: { rating: number; rated_at: string; movie: FilmBriefDto }[];
    next_cursor: string | null;
  }>(`/users/${encodeURIComponent(username)}/ratings`, { limit: 24, cursor });
  return {
    items: page.items.map((dto) => ({ rating: dto.rating, ratedOn: dto.rated_at, film: toFilm(dto.movie) })),
    nextCursor: page.next_cursor,
  };
}

// ---------- diary ----------

interface DiaryEntryDto {
  id: number;
  watched_on: string;
  rewatch: boolean;
  rating: number | null;
  movie: FilmBriefDto;
}

const toEntry = (dto: DiaryEntryDto): DiaryEntry => ({
  id: dto.id,
  watchedOn: dto.watched_on,
  rewatch: dto.rewatch,
  rating: dto.rating,
  film: toFilm(dto.movie),
});

export async function getDiary(username: string, cursor?: string | null): Promise<Page<DiaryEntry>> {
  const page = await apiGet<{ items: DiaryEntryDto[]; next_cursor: string | null }>(
    `/users/${encodeURIComponent(username)}/diary`,
    { limit: 30, cursor },
  );
  return { items: page.items.map(toEntry), nextCursor: page.next_cursor };
}

export class DiaryError extends Error {}

export async function logWatch(movieId: number, watchedOn: string): Promise<DiaryEntry> {
  try {
    return toEntry(await apiRequest<DiaryEntryDto>('/me/diary', { method: 'POST', body: { movie_id: movieId, watched_on: watchedOn } }));
  } catch (error) {
    if (error instanceof ApiError && error.status === 422 && typeof error.detail === 'string') throw new DiaryError(error.detail);
    if (error instanceof ApiError && error.status === 422) throw new DiaryError('Pick a valid date.');
    throw new DiaryError('Could not save it. Check your connection and try again.');
  }
}

export function deleteDiaryEntry(entryId: number): Promise<void> {
  return apiRequest<void>(`/me/diary/${entryId}`, { method: 'DELETE' });
}

// ---------- reviews and stats ----------

interface UserReviewDto {
  id: number;
  body: string;
  created_at: string;
  updated_at: string;
  has_spoilers?: boolean;
  author_rating: number | null;
  movie: FilmBriefDto;
}

export async function getUserReviews(username: string, cursor?: string | null): Promise<Page<UserReview>> {
  const page = await apiGet<{ items: UserReviewDto[]; next_cursor: string | null }>(
    `/users/${encodeURIComponent(username)}/reviews`,
    { limit: 20, cursor },
  );
  return {
    items: page.items.map((dto) => ({
      id: dto.id,
      body: dto.body,
      postedOn: dto.created_at,
      edited: dto.updated_at !== dto.created_at,
      rating: dto.author_rating,
      hasSpoilers: dto.has_spoilers ?? false,
      film: toFilm(dto.movie),
    })),
    nextCursor: page.next_cursor,
  };
}

interface StatsDto {
  year: number | null;
  films_watched: number;
  diary_entries: number;
  rewatches: number;
  watch_minutes: number;
  entries_without_runtime: number;
  ratings_count: number;
  average_rating: number | null;
  rating_distribution: number[];
  reviews_count: number;
  top_genres: { genre: string; films: number }[];
  per_month: { month: string; entries: number }[];
  per_year: { year: number; entries: number; films: number }[];
  hidden?: ProfileSection[];
}

/** year undefined = all time. */
export async function getStats(username: string, year?: number): Promise<Stats> {
  const d = await apiGet<StatsDto>(`/users/${encodeURIComponent(username)}/stats`, { year });
  return {
    year: d.year,
    filmsWatched: d.films_watched,
    diaryEntries: d.diary_entries,
    rewatches: d.rewatches,
    watchMinutes: d.watch_minutes,
    entriesWithoutRuntime: d.entries_without_runtime,
    ratingsCount: d.ratings_count,
    averageRating: d.average_rating,
    ratingDistribution: d.rating_distribution,
    reviewsCount: d.reviews_count,
    topGenres: d.top_genres,
    perMonth: d.per_month,
    perYear: d.per_year,
    hidden: d.hidden ?? [],
  };
}
