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
}

/** One device you're signed in on. */
export interface Session {
  id: string;
  device: string;
  startedAt: string;
  lastActiveAt: string;
  current: boolean;
}
