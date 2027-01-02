import { matchPath } from 'react-router-dom';

/*
  The addresses in App.tsx, for error reports: "/u/:username" says which page
  broke without saying whose. A test checks that none is missing.
  A fixed word comes before a ":part" that would match it too.
*/
export const ROUTES = [
  '/',
  '/discover',
  '/movie/:id',
  '/person/:id',
  '/watchlist',
  '/analytics',
  '/profile',
  '/u/:username',
  '/u/:username/stats',
  '/connections',
  '/groups',
  '/groups/discover',
  '/groups/invitations',
  '/groups/:id/:section?',
  '/settings/:section?',
  '/verify-email',
  '/reset-password',
  '/privacy',
];

/** "/u/ada" -> "/u/:username"; "*" for an address we don't have. */
export const routePattern = (path: string): string => ROUTES.find((route) => matchPath(route, path)) ?? '*';
