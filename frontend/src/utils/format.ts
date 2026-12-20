import type { Movie } from '../types/movie';

export function releaseYear(movie: Movie): string {
  return movie.releaseDate.slice(0, 4);
}

/** 148 -> "2h 28m" */
export function formatRuntime(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0 ? `${hours}h ${rest}m` : `${rest}m`;
}

/** 3 -> "03": used for the cinematic numbering in rows and the hero reel. */
export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}
