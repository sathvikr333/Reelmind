/*
  Where a film can be watched in one country: GET /movies/{id}/providers.
  Who lists it comes from TMDB (from JustWatch); the address on each service
  is found by our API. The API's `link` (TMDB's own page) is not used here:
  "watch" should lead to the service, not to another list.
*/
import { apiGet } from './client';

/** "film" = the film's own page on the service, "search" = its search for the title. */
export type UrlKind = 'film' | 'search';

/** The address and its kind come together: either both are set or both are null. */
export type PlatformUrl = { url: string; urlKind: UrlKind } | { url: null; urlKind: null };

export type Platform = {
  id: number;
  name: string;
  logoPath: string | null;
} & PlatformUrl;

export interface WatchOptions {
  region: string;
  stream: Platform[];
  free: Platform[];
  ads: Platform[];
  rent: Platform[];
  buy: Platform[];
  /** Countries that have any listing for this film. */
  regions: string[];
}

interface PlatformDto {
  id: number;
  name: string;
  logo_path: string | null;
  // Missing when the API is older than the website.
  url?: string | null;
  url_kind?: string | null;
}

interface WatchOptionsDto {
  region: string;
  stream: PlatformDto[];
  free: PlatformDto[];
  ads: PlatformDto[];
  rent: PlatformDto[];
  buy: PlatformDto[];
  regions: string[];
}

const SERVICE_HOSTS = new Set([
  'www.netflix.com',
  'www.primevideo.com',
  'www.amazon.com',
  'tv.apple.com',
  'www.hotstar.com',
  'mubi.com',
  'www.youtube.com',
  'play.google.com',
  'www.hoichoi.tv',
]);

const NO_URL: PlatformUrl = { url: null, urlKind: null };

/** Part of the address comes from third parties, so it must prove where it goes
    before it becomes an href: a "javascript:" URL or a look-alike site is dropped. */
export function safePlatformUrl(value: unknown, kind: unknown): PlatformUrl {
  if (typeof value !== 'string' || (kind !== 'film' && kind !== 'search')) return NO_URL;
  try {
    const url = new URL(value);
    const plain = url.protocol === 'https:' && !url.username && !url.password && !url.port;
    return plain && SERVICE_HOSTS.has(url.hostname) ? { url: url.href, urlKind: kind } : NO_URL;
  } catch {
    return NO_URL; // not a full URL
  }
}

const toPlatform = ({ id, name, logo_path, url, url_kind }: PlatformDto): Platform => ({
  id,
  name,
  logoPath: logo_path,
  ...safePlatformUrl(url, url_kind),
});

export async function getWatchOptions(movieId: number, region: string): Promise<WatchOptions> {
  const dto = await apiGet<WatchOptionsDto>(`/movies/${movieId}/providers`, { region });
  return {
    region: dto.region,
    stream: dto.stream.map(toPlatform),
    free: dto.free.map(toPlatform),
    ads: dto.ads.map(toPlatform),
    rent: dto.rent.map(toPlatform),
    buy: dto.buy.map(toPlatform),
    regions: dto.regions,
  };
}
