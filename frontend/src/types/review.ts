export interface Review {
  id: string;
  movieId: number;
  username: string;
  rating: number; // 1-10, same range as the database CHECK constraint
  postedOn: string; // ISO date
  body: string;
  /** True for reviews written in this browser (vs the sample ones). */
  mine?: boolean;
}

export interface ReviewDraft {
  rating: number;
  body: string;
}
