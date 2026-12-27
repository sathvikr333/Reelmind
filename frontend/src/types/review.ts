export interface Review {
  id: number;
  movieId: number;
  username: string;
  avatarUrl: string | null;
  /** The author's current rating of the film (1-10), or null if they haven't rated it. */
  rating: number | null;
  postedOn: string; // ISO date-time
  edited: boolean;
  body: string;
  hasSpoilers: boolean;
}

export interface ReviewPage {
  reviews: Review[];
  /** Pass to getReviews for the next page; null = no more. */
  nextCursor: string | null;
  total: number;
}

export type Reaction = 'like' | 'dislike';

/** What the signed-in user has done with one film. */
export interface MyFilmState {
  rating: number | null;
  reaction: Reaction | null;
  review: Review | null;
  timesWatched: number; // diary entries for this film
  lastWatchedOn: string | null;
}
