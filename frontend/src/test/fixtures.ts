/* JSON exactly as the API sends it. */
import type { MovieDto } from '../api/movies';

export function movieDto(id: number, extra: Partial<MovieDto> = {}): MovieDto {
  return {
    id,
    tmdb_id: id + 1000,
    title: `Film ${id}`,
    overview: 'A film.',
    release_date: '2010-07-16',
    release_year: 2010,
    runtime_minutes: 100,
    poster_path: null,
    backdrop_path: null,
    popularity: 1,
    vote_average: 7,
    vote_count: 10,
    tagline: null,
    director: null,
    top_cast: [],
    trailer_key: null,
    genres: ['Drama'],
    rating_avg: null,
    rating_count: 0,
    review_count: 0,
    like_count: 0,
    dislike_count: 0,
    ...extra,
  };
}

export function authBody(id = 1, username = 'ada') {
  return {
    access_token: `token-${id}`,
    token_type: 'bearer',
    expires_in: 900,
    user: { id, username, email: `${username}@example.com`, created_at: '2026-01-01T00:00:00Z' },
  };
}

export function statsDto(extra: Partial<MovieDto> = {}) {
  const { rating_avg, rating_count, review_count, like_count, dislike_count } = movieDto(1, extra);
  return { rating_avg, rating_count, review_count, like_count, dislike_count };
}

/** A promise you resolve by hand, to control the order responses arrive in. */
export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

export function settingsDto(preferences: object = {}, privacy: object = {}) {
  return {
    privacy: {
      profile_visibility: 'public',
      watchlist_visibility: 'private',
      watched_visibility: 'public',
      ratings_visibility: 'public',
      reviews_visibility: 'public',
      connections_visibility: 'connections',
      discoverable: true,
      connect_from: 'everyone',
      invite_from: 'connections',
      ...privacy,
    },
    preferences: {
      autoplay_trailers: true,
      hide_spoilers: true,
      reduce_motion: false,
      favourite_genres: [],
      notify_connection_request: true,
      notify_connection_accepted: true,
      notify_group_invite: true,
      notify_group_recommendation: true,
      notify_group_activity: true,
      ...preferences,
    },
  };
}

export function personDto(username: string, extra: object = {}) {
  return { username, display_name: null, avatar_url: null, ...extra };
}
