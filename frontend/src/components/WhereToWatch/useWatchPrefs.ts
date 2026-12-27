/*
  The viewer's country and preferred platform, kept in this browser.
  Anything can be in localStorage (an old format, a hand edit), so both values
  are checked before use instead of trusted to have the right type.
*/
import { useLocalStorage } from '../../hooks/useLocalStorage';

export interface PreferredPlatform {
  id: number;
  name: string;
}

const DEFAULT_COUNTRY = 'IN';

const isCountry = (value: unknown): value is string => typeof value === 'string' && /^[A-Z]{2}$/.test(value);

function isPlatform(value: unknown): value is PreferredPlatform {
  if (typeof value !== 'object' || value === null) return false;
  const { id, name } = value as Record<string, unknown>;
  return typeof id === 'number' && typeof name === 'string';
}

export function useWatchPrefs() {
  const [storedCountry, setCountry] = useLocalStorage<unknown>('reelmind.watchCountry', DEFAULT_COUNTRY);
  const [storedPlatform, setPlatform] = useLocalStorage<unknown>('reelmind.watchPlatform', null);
  return {
    country: isCountry(storedCountry) ? storedCountry : DEFAULT_COUNTRY,
    setCountry: (code: string) => setCountry(code),
    preferred: isPlatform(storedPlatform) ? storedPlatform : null,
    setPreferred: (platform: PreferredPlatform | null) => setPlatform(platform),
  };
}
