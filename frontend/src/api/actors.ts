/*
  Actors: a film's cast, one person's details and their filmography.
  (people.ts is about ReelMind's members.) Ids are TMDB's person ids.
*/
import type { CastMember, FilmCredit, FilmPerson } from '../types/actor';
import type { Page } from '../types/user';
import { ApiError, apiGet } from './client';
import { toMovie, type MovieDto } from './movies';

interface CastMemberDto {
  person_id: number;
  name: string;
  character: string | null;
  profile_path: string | null;
}

interface FilmPersonDto {
  id: number;
  name: string;
  known_for: string | null;
  biography: string | null;
  birthday: string | null;
  deathday: string | null;
  place_of_birth: string | null;
  profile_path: string | null;
  films_total: number;
}

interface FilmCreditDto {
  tmdb_id: number;
  title: string;
  release_date: string | null;
  poster_path: string | null;
  vote_average: number | null;
  character: string | null;
  movie: MovieDto | null;
}

export async function getCast(movieId: number): Promise<CastMember[]> {
  const cast = await apiGet<CastMemberDto[]>(`/movies/${movieId}/cast`);
  return cast.map((p) => ({ id: p.person_id, name: p.name, character: p.character, profilePath: p.profile_path }));
}

/** undefined = no such person (404); any other failure is thrown. */
export async function getActor(id: number): Promise<FilmPerson | undefined> {
  if (!Number.isInteger(id) || id < 1 || id >= 2 ** 31) return undefined; // e.g. /person/abc
  try {
    const p = await apiGet<FilmPersonDto>(`/people/${id}`);
    return {
      id: p.id,
      name: p.name,
      knownFor: p.known_for,
      biography: p.biography,
      birthday: p.birthday,
      deathday: p.deathday,
      placeOfBirth: p.place_of_birth,
      profilePath: p.profile_path,
      filmsTotal: p.films_total,
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return undefined;
    throw error;
  }
}

/** Newest first; films without a date come last. */
export async function getFilmography(id: number, cursor?: string | null): Promise<Page<FilmCredit>> {
  const page = await apiGet<{ items: FilmCreditDto[]; next_cursor: string | null }>(`/people/${id}/films`, { cursor });
  return {
    items: page.items.map((f) => ({
      tmdbId: f.tmdb_id,
      title: f.title,
      releaseDate: f.release_date,
      posterPath: f.poster_path,
      rating: f.vote_average,
      character: f.character,
      movie: f.movie && toMovie(f.movie),
    })),
    nextCursor: page.next_cursor,
  };
}
