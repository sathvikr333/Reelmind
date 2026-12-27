/* Public profiles, the diary and statistics (backend/app/routers/users.py, diary.py). */

/** Just enough of a film for a list row: title, year, poster. */
export interface FilmBrief {
  id: number;
  title: string;
  releaseYear: number | null;
  posterPath: string | null;
  runtimeMinutes: number | null;
}

export interface Profile {
  username: string;
  displayName: string | null;
  bio: string | null;
  joined: string; // ISO date-time
  counts: { filmsWatched: number; diaryEntries: number; ratings: number; reviews: number; watchlist: number };
}

export interface DiaryEntry {
  id: number;
  watchedOn: string; // "2026-03-05"
  rewatch: boolean;
  rating: number | null;
  film: FilmBrief;
}

export interface UserReview {
  id: number;
  body: string;
  postedOn: string;
  edited: boolean;
  rating: number | null;
  film: FilmBrief;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Stats {
  year: number | null; // null = all time
  filmsWatched: number; // distinct films
  diaryEntries: number; // every watch, rewatches included
  rewatches: number;
  watchMinutes: number;
  entriesWithoutRuntime: number;
  ratingsCount: number;
  averageRating: number | null;
  ratingDistribution: number[]; // [1s, 2s, ..., 10s]
  reviewsCount: number;
  topGenres: { genre: string; films: number }[];
  perMonth: { month: string; entries: number }[]; // "2026-03"
  perYear: { year: number; entries: number; films: number }[];
}
