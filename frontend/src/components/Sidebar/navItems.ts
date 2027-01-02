import type { IconName } from '../Icon';

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  /** Also a tab in the bar at the bottom of a phone, which has room for five. */
  tab?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Home', icon: 'home', tab: true },
  { to: '/watchlist', label: 'Watchlist', icon: 'bookmark', tab: true },
  { to: '/groups', label: 'Groups', icon: 'film', tab: true },
  { to: '/connections', label: 'Connections', icon: 'users' },
  { to: '/analytics', label: 'Analytics', icon: 'chart', tab: true },
  { to: '/profile', label: 'Profile', icon: 'user', tab: true },
  { to: '/settings', label: 'Settings', icon: 'sliders' },
];
