/* Group JSON exactly as the API sends it. */
import { personDto } from './fixtures';

export function groupDto(id: number, extra: object = {}) {
  return {
    id,
    name: `Group ${id}`,
    description: null,
    visibility: 'private',
    cover_path: null,
    cover_movie_id: null,
    member_count: 3,
    my_role: 'member',
    invited: false,
    created_at: '2026-01-01T00:00:00Z',
    ...extra,
  };
}

export function groupFilmDto(movieId: number, extra: object = {}) {
  return {
    id: movieId + 100,
    movie: { id: movieId, title: `Film ${movieId}`, release_year: 2010, poster_path: null, runtime_minutes: 100 },
    added_by: personDto('bea'),
    mine: false,
    note: null,
    recommended: true,
    on_watchlist: false,
    likes: 2,
    dislikes: 0,
    my_vote: null,
    member_rating_avg: null,
    member_rating_count: 0,
    created_at: '2026-01-01T00:00:00Z',
    ...extra,
  };
}
