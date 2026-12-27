/*
  Where a film can be watched in one country: GET /movies/{id}/providers.
  The data is TMDB's (from JustWatch) and has ONE link per film and country,
  not one per platform.
*/
import { apiGet } from './client';

export interface Platform {
  id: number;
  name: string;
  logoPath: string | null;
}

export interface WatchOptions {
  region: string;
  /** TMDB's watch page, or null if there is none we are willing to link to. */
  link: string | null;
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
}

interface WatchOptionsDto {
  region: string;
  link: string | null;
  stream: PlatformDto[];
  free: PlatformDto[];
  ads: PlatformDto[];
  rent: PlatformDto[];
  buy: PlatformDto[];
  regions: string[];
}

const TMDB_HOSTS = new Set(['www.themoviedb.org', 'themoviedb.org']);

/** The link comes from a third party, so it must prove where it goes before it
    becomes an href: a "javascript:" URL or a look-alike site is dropped. */
export function safeWatchLink(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && TMDB_HOSTS.has(url.host) ? url.href : null;
  } catch {
    return null; // not a full URL
  }
}

const toPlatform = ({ id, name, logo_path }: PlatformDto): Platform => ({ id, name, logoPath: logo_path });

export async function getWatchOptions(movieId: number, region: string): Promise<WatchOptions> {
  const dto = await apiGet<WatchOptionsDto>(`/movies/${movieId}/providers`, { region });
  return {
    region: dto.region,
    link: safeWatchLink(dto.link),
    stream: dto.stream.map(toPlatform),
    free: dto.free.map(toPlatform),
    ads: dto.ads.map(toPlatform),
    rent: dto.rent.map(toPlatform),
    buy: dto.buy.map(toPlatform),
    regions: dto.regions,
  };
}
