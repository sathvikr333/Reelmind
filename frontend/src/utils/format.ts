import type { Movie } from '../types/movie';

/* Real data can lack a date, runtime or rating, so each formatter accepts
   null. Formatters that return null mean "leave this out": callers render
   nothing rather than a fake value like "0m". */

export function releaseYear(movie: Movie): string | null {
  return movie.releaseDate ? movie.releaseDate.slice(0, 4) : null;
}

/** 148 -> "2h 28m"; unknown -> null */
export function formatRuntime(minutes: number | null): string | null {
  if (minutes === null) return null;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0 ? `${hours}h ${rest}m` : `${rest}m`;
}

/** 7.84 -> "7.8"; no votes yet -> an en dash (a rating of 0 would be a lie). */
export function formatRating(rating: number | null): string {
  return rating === null ? '\u2013' : rating.toFixed(1);
}

/** Joins the parts that exist: ["Drama", null, "2h"] -> "Drama \u00b7 2h" */
export function joinMeta(parts: (string | null | undefined)[], separator = ' \u00b7 '): string {
  return parts.filter(Boolean).join(separator);
}

/** 3 -> "03": used for the cinematic numbering in rows and the hero reel. */
export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Today in the visitor's own time zone, as "YYYY-MM-DD" (what <input type=date> uses).
 *  toISOString() alone is UTC, which is "tomorrow" or "yesterday" for part of the day in many places. */
export function localToday(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}
