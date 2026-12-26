/*
  Builds TMDB image URLs. TMDB stores only a path like "/abc.jpg";
  the size is chosen by the frontend. Smaller sizes load faster, so
  each component asks for the smallest size that still looks sharp.
*/
const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p';

export type PosterSize = 'w185' | 'w342' | 'w500' | 'w780';
export type BackdropSize = 'w300' | 'w780' | 'w1280' | 'original';

// A film may have no image (null): then there is no URL, and the caller
// shows its placeholder instead of requesting ".../w342null".
export function posterUrl(path: string | null, size: PosterSize = 'w342'): string | undefined {
  return path ? `${TMDB_IMAGE_BASE}/${size}${path}` : undefined;
}

export function backdropUrl(path: string | null, size: BackdropSize = 'w1280'): string | undefined {
  return path ? `${TMDB_IMAGE_BASE}/${size}${path}` : undefined;
}
