/*
  Downloads code just before it is needed, so splitting the site into pages
  doesn't make it feel slower: the page behind a link as soon as the link is
  about to be used, and the likeliest next things when the browser is idle.
*/
import { SESSION_HINT } from '../api/client';
import { AuthDialog } from '../components/Auth/AuthDialog';
import { TrailerDialog } from '../components/TrailerModal/TrailerDialog';
import { MovieDetailsPage, preloadPage } from '../pages/lazyPages';
import { storage } from './storage';

/** One listener for every link, so no component has to think of it. */
function linkAhead(event: Event): void {
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (link instanceof HTMLAnchorElement && link.origin === window.location.origin) void preloadPage(link.pathname);
}

/** The person asked their browser to use less data. */
const savesData = () => (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;

function whenIdle(run: () => void): void {
  // Safari has no requestIdleCallback.
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 5_000 });
  else setTimeout(run, 2_000);
}

export function startPreloading(): void {
  // The page this address is for, without waiting for React to ask for it.
  void preloadPage(window.location.pathname);

  for (const type of ['pointerover', 'focusin', 'touchstart']) {
    document.addEventListener(type, linkAhead, { passive: true });
  }

  const nextLikely = async () => {
    if (savesData()) return;
    await MovieDetailsPage.preload();
    await TrailerDialog.preload();
    if (storage.get(SESSION_HINT) === null) await AuthDialog.preload();
  };
  const afterLoad = () => whenIdle(() => void nextLikely());
  if (document.readyState === 'complete') afterLoad();
  else window.addEventListener('load', afterLoad, { once: true });
}
