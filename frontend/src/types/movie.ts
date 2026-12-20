/*
  The shape of a movie as the frontend uses it.
  When the FastAPI backend is ready, its JSON response should match this
  (or the api/ layer converts it to this shape), so no component has to change.
*/
export interface Movie {
  id: number;
  tmdbId: number;
  title: string;
  logline: string;
  overview: string;
  releaseDate: string; // ISO date, e.g. "2010-07-16"
  runtimeMinutes: number;
  genres: string[];
  director: string;
  cast: string[];
  tmdbRating: number; // 0-10, TMDB's community score
  popularity: number;
  posterPath: string; // TMDB image path, e.g. "/abc.jpg"
  backdropPath: string;
  trailerKey: string; // YouTube video id
}
