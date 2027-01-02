/* Privacy, preferences, the profile picture and server features (backend/app/routers/settings.py). */
import type { Features, Preferences, PrivacySettings } from '../types/settings';
import { toSessionUser, type SessionUser } from './auth';
import { apiGet, apiRequest, type AuthResponse } from './client';

// The API says snake_case, the site camelCase; the names are otherwise the same.
type Json = Record<string, unknown>;
const toCamel = (dto: Json) =>
  Object.fromEntries(Object.entries(dto).map(([k, v]) => [k.replace(/_(.)/g, (_, c: string) => c.toUpperCase()), v]));
const toSnake = (value: object) =>
  Object.fromEntries(Object.entries(value).map(([k, v]) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), v]));

/** What counts until the server has said otherwise: everything is there. A
    feature that is off is refused by the server anyway. */
export const ALL_FEATURES: Features = {
  email: true,
  avatars: true,
  twoFactor: true,
  signUp: true,
  groups: true,
  reviews: true,
  environment: 'production',
};

/** Ask useFeatures() instead: it shares one answer with the whole site. */
export const getFeatures = async (): Promise<Features> => ({
  ...ALL_FEATURES,
  ...toCamel(await apiGet<Json>('/features')),
});

export interface Settings {
  privacy: PrivacySettings;
  preferences: Preferences;
}

export async function getSettings(): Promise<Settings> {
  const dto = await apiGet<{ privacy: Json; preferences: Json }>('/me/settings');
  return {
    privacy: toCamel(dto.privacy) as unknown as PrivacySettings,
    preferences: toCamel(dto.preferences) as unknown as Preferences,
  };
}

/** Only the settings given are changed; the answer is all of them. */
export async function savePrivacy(changes: Partial<PrivacySettings>): Promise<PrivacySettings> {
  const dto = await apiRequest<Json>('/me/settings/privacy', { method: 'PATCH', body: toSnake(changes) });
  return toCamel(dto) as unknown as PrivacySettings;
}

export async function savePreferences(changes: Partial<Preferences>): Promise<Preferences> {
  const dto = await apiRequest<Json>('/me/settings/preferences', { method: 'PATCH', body: toSnake(changes) });
  return toCamel(dto) as unknown as Preferences;
}

// ---------- profile picture ----------

export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
export const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

type UserDto = AuthResponse['user'];

/** The image itself is the request body; the server checks and re-encodes it. */
export const uploadAvatar = async (image: Blob): Promise<SessionUser> =>
  toSessionUser(await apiRequest<UserDto>('/me/avatar', { method: 'PUT', body: image }));
export const removeAvatar = async (): Promise<SessionUser> =>
  toSessionUser(await apiRequest<UserDto>('/me/avatar', { method: 'DELETE' }));
