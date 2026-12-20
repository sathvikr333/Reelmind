/*
  Builds TMDB image URLs. TMDB stores only a path like "/abc.jpg";
  the size is chosen by the frontend. Smaller sizes load faster, so
  each component asks for the smallest size that still looks sharp.
*/
const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p';

export type PosterSize = 'w185' | 'w342' | 'w500' | 'w780';
export type BackdropSize = 'w300' | 'w780' | 'w1280' | 'original';

export function posterUrl(path: string, size: PosterSize = 'w342'): string {
  return `${TMDB_IMAGE_BASE}/${size}${path}`;
}

export function backdropUrl(path: string, size: BackdropSize = 'w1280'): string {
  return `${TMDB_IMAGE_BASE}/${size}${path}`;
}
