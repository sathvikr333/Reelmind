/* Public profiles, the diary and statistics (backend/app/routers/users.py, diary.py). */

import type { Relationship } from './social';

/** Just enough of a film for a list row: title, year, poster. */
export interface FilmBrief {
  id: number;
  title: string;
  releaseYear: number | null;
  posterPath: string | null;
  runtimeMinutes: number | null;
}

/** The parts of a profile that have their own privacy setting. */
export type ProfileSection = 'watchlist' | 'watched' | 'ratings' | 'reviews' | 'connections';

/** A profile as YOU may see it. */
export interface Profile {
  username: string;
  displayName: string | null;
  bio: string | null;
  avatarUrl: string | null;
  joined: string | null; // ISO date-time
  /** null = that section isn't open to you. */
  counts: {
    filmsWatched: number | null;
    diaryEntries: number | null;
    ratings: number | null;
    reviews: number | null;
    watchlist: number | null;
    connections: number | null;
  };
  /** The whole profile is closed to you: only the name and picture are filled in. */
  restricted: boolean;
  visible: Partial<Record<ProfileSection, boolean>>;
  relationship: Relationship | null; // null = you're not signed in
  canConnect: boolean;
}

export interface DiaryEntry {
  id: number;
  watchedOn: string; // "2026-03-05"
  rewatch: boolean;
  rating: number | null;
  film: FilmBrief;
}

export interface UserRating {
  rating: number; // 1-10
  ratedOn: string; // ISO date-time
  film: FilmBrief;
}

export interface UserReview {
  id: number;
  body: string;
  postedOn: string;
  edited: boolean;
  rating: number | null;
  hasSpoilers: boolean;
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
  /** Sections not open to you: their numbers above are zero or empty. */
  hidden: ProfileSection[];
}
