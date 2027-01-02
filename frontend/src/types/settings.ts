import type { Theme } from '../utils/theme';

/* Settings kept on the server (backend/app/routers/settings.py, account.py). */

export type Visibility = 'public' | 'connections' | 'private';

export interface PrivacySettings {
  profileVisibility: Visibility;
  watchlistVisibility: Visibility;
  watchedVisibility: Visibility;
  ratingsVisibility: Visibility;
  reviewsVisibility: Visibility;
  connectionsVisibility: Visibility;
  /** Can other members find you by searching? */
  discoverable: boolean;
  connectFrom: 'everyone' | 'mutuals' | 'nobody';
  inviteFrom: 'connections' | 'nobody';
}

export interface Preferences {
  autoplayTrailers: boolean;
  hideSpoilers: boolean;
  reduceMotion: boolean;
  theme: Theme;
  favouriteGenres: string[];
  notifyConnectionRequest: boolean;
  notifyConnectionAccepted: boolean;
  notifyGroupInvite: boolean;
  notifyGroupRecommendation: boolean;
  notifyGroupActivity: boolean;
}

/** What this server is set up for, so the site can hide what can't work. */
export interface Features {
  email: boolean;
  avatars: boolean;
  /** Setting up two-factor sign-in. Whoever has it can always switch it off. */
  twoFactor: boolean;
  signUp: boolean;
  groups: boolean;
  /** Writing reviews; reading them always works. */
  reviews: boolean;
  environment: 'development' | 'staging' | 'production';
}

export interface TwoFactorStatus {
  /** false = the server can't check app codes at the moment (recovery codes do work). */
  available: boolean;
  enabled: boolean;
  recoveryCodesLeft: number;
}

/** One device you're signed in on. */
export interface Session {
  id: string;
  device: string;
  startedAt: string;
  lastActiveAt: string;
  current: boolean;
}
