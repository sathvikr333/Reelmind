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

/** For srcSet, on a picture as wide as the screen: phones take the small one. */
export function backdropSrcSet(path: string | null): string | undefined {
  return path ? `${backdropUrl(path, 'w780')} 780w, ${backdropUrl(path, 'w1280')} 1280w` : undefined;
}

// Portraits: w185 for a card, h632 (632px high) for the actor's own page.
export function profileUrl(path: string | null, size: 'w185' | 'h632' = 'w185'): string | undefined {
  return path ? `${TMDB_IMAGE_BASE}/${size}${path}` : undefined;
}

// Platform logos are shown at 40px, so the small size is enough even on sharp screens.
export function logoUrl(path: string | null): string | undefined {
  return path ? `${TMDB_IMAGE_BASE}/w92${path}` : undefined;
}
