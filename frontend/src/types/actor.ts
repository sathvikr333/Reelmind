import type { Movie } from './movie';

/** One actor in a film's cast. `id` opens /person/:id. */
export interface CastMember {
  id: number;
  name: string;
  character: string | null;
  profilePath: string | null;
}

/** An actor's page. TMDB doesn't know everything, so most parts can be null. */
export interface FilmPerson {
  id: number;
  name: string;
  knownFor: string | null; // e.g. "Acting"
  biography: string | null;
  birthday: string | null; // ISO date
  deathday: string | null;
  placeOfBirth: string | null;
  profilePath: string | null;
  filmsTotal: number;
}

/** A film an actor was in. */
export interface FilmCredit {
  tmdbId: number;
  title: string;
  releaseDate: string | null;
  posterPath: string | null;
  rating: number | null; // 0-10 on TMDB
  character: string | null;
  /** null when ReelMind has no page for it: shown, but not a link. */
  movie: Movie | null;
}
