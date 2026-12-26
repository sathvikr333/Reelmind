/*
  The shape of a movie as the frontend uses it.
  The API sends snake_case JSON (see api/movies.ts: toMovie); this is the
  camelCase shape components use. `| null` means real data can lack it
  (TMDB doesn't know every runtime, trailer or poster), so every component
  that shows such a field has to handle "missing".
*/
export interface Movie {
  id: number;
  tmdbId: number;
  title: string;
  logline: string; // the tagline, or the first sentence of the overview
  overview: string;
  releaseDate: string | null; // ISO date, e.g. "2010-07-16"
  runtimeMinutes: number | null;
  genres: string[];
  director: string | null;
  cast: string[];
  tmdbRating: number | null; // 0-10, TMDB's community score; null = no votes yet
  popularity: number;
  posterPath: string | null; // TMDB image path, e.g. "/abc.jpg"
  backdropPath: string | null;
  trailerKey: string | null; // YouTube video id
  community: CommunityStats;
}

/** ReelMind's own numbers (not TMDB's): from this site's users. */
export interface CommunityStats {
  ratingAvg: number | null; // 1-10; null = nobody on ReelMind has rated it yet
  ratingCount: number;
  reviewCount: number;
  likeCount: number;
  dislikeCount: number;
}
