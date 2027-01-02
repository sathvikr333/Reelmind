/*
  Every page except the home page is its own download, fetched when its link
  gets the pointer, the focus or a finger, or at the latest when it opens.
*/
import { lazyPage } from '../utils/lazy';

export const AnalyticsPage = lazyPage(() => import('./AnalyticsPage').then((m) => m.AnalyticsPage));
export const ConnectionsPage = lazyPage(() => import('./ConnectionsPage').then((m) => m.ConnectionsPage));
export const GroupPage = lazyPage(() => import('./GroupPage').then((m) => m.GroupPage));
export const GroupsPage = lazyPage(() => import('./GroupsPage').then((m) => m.GroupsPage));
export const MovieDetailsPage = lazyPage(() => import('./MovieDetailsPage').then((m) => m.MovieDetailsPage));
export const PersonPage = lazyPage(() => import('./PersonPage').then((m) => m.PersonPage));
export const PrivacyPolicyPage = lazyPage(() => import('./PrivacyPolicyPage').then((m) => m.PrivacyPolicyPage));
export const ProfilePage = lazyPage(() => import('./ProfilePage').then((m) => m.ProfilePage));
export const ResetPasswordPage = lazyPage(() => import('./ResetPasswordPage').then((m) => m.ResetPasswordPage));
export const SettingsPage = lazyPage(() => import('./SettingsPage').then((m) => m.SettingsPage));
export const UserPage = lazyPage(() => import('./UserPage').then((m) => m.UserPage));
export const VerifyEmailPage = lazyPage(() => import('./VerifyEmailPage').then((m) => m.VerifyEmailPage));
export const WatchlistPage = lazyPage(() => import('./WatchlistPage').then((m) => m.WatchlistPage));

/** Same addresses as the routes in App.tsx (lazyPages.test.ts compares them). */
const ADDRESSES: [RegExp, { preload: () => Promise<void> }][] = [
  [/^\/movie\/[^/]+$/, MovieDetailsPage],
  [/^\/person\/[^/]+$/, PersonPage],
  [/^\/watchlist$/, WatchlistPage],
  [/^\/(?:analytics|u\/[^/]+\/stats)$/, AnalyticsPage],
  [/^\/profile$/, ProfilePage],
  [/^\/u\/[^/]+$/, UserPage],
  [/^\/connections$/, ConnectionsPage],
  [/^\/groups(?:\/discover|\/invitations)?$/, GroupsPage],
  [/^\/groups\/[^/]+(?:\/[^/]+)?$/, GroupPage],
  [/^\/settings(?:\/[^/]+)?$/, SettingsPage],
  [/^\/verify-email$/, VerifyEmailPage],
  [/^\/reset-password$/, ResetPasswordPage],
  [/^\/privacy$/, PrivacyPolicyPage],
];

export function preloadPage(path: string): Promise<void> | undefined {
  return ADDRESSES.find(([address]) => address.test(path))?.[1].preload();
}
