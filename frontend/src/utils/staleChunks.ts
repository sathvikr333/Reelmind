/*
  Every deploy gives the page files new names. A tab opened before it still
  asks for the old ones when you go to another page, and they are gone. A
  reload fetches the new version. Only ONCE per window, though: if the file is
  missing for another reason, reloading forever would be worse than the error
  (ErrorBoundary then shows its message and a button).
*/
const KEY = 'reelmind.reloadedAt';
export const RELOAD_WINDOW_MS = 5 * 60_000;
let reloading = false;

/** A new version is on its way in, so errors of this one don't matter now. */
export const isReloading = () => reloading;

let ahead = 0;

/** Download code that may be needed soon. If that fails nothing happens:
    a page must not reload because the pointer passed over a link. */
export async function fetchAhead(load: () => Promise<unknown>): Promise<void> {
  ahead++;
  try {
    await load();
  } catch {
    /* tried again when it is really needed */
  } finally {
    ahead--;
  }
}

/** For Vite's `vite:preloadError` event: code that couldn't be downloaded.
    Pages and dialogs (utils/lazy.tsx) also report their own failures. */
export function onPreloadError(): void {
  if (ahead === 0) handleStaleChunk();
}

/** Reload to get the new version. */
export function handleStaleChunk(reload = () => window.location.reload(), now = Date.now()): void {
  if (!navigator.onLine) return; // it would swap the page for the browser's error
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? -Infinity);
    if (now - last <= RELOAD_WINDOW_MS) return;
    sessionStorage.setItem(KEY, String(now));
  } catch {
    return; // storage is blocked: nothing would stop a loop
  }
  reloading = true;
  reload();
}
