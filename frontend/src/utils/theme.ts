/*
  Dark, light, or whatever the device uses. The choice is a preference
  (PreferencesProvider); this browser also keeps a copy, which public/theme.js
  reads before the first paint. Colours themselves are in styles/tokens.css.
*/
export type Theme = 'dark' | 'light' | 'system';
export type ShownTheme = 'dark' | 'light';

const KEY = 'reelmind.theme';
export const DEVICE_IS_LIGHT = '(prefers-color-scheme: light)';
/** The browser's own bars; the same as --c-bg in tokens.css. */
const BAR_COLOUR: Record<ShownTheme, string> = { dark: '#050505', light: '#f6efe2' };

const isTheme = (value: unknown): value is Theme => value === 'dark' || value === 'light' || value === 'system';

/** The theme this browser showed last; it may be someone's who has signed out. */
export function lastTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY);
    return isTheme(saved) ? saved : 'dark';
  } catch {
    return 'dark';
  }
}

export function rememberTheme(theme: Theme): void {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* storage is blocked: it still works until the page is closed */
  }
}

export function showTheme(theme: ShownTheme): void {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;
  const bar = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (bar) bar.content = BAR_COLOUR[theme];
}
