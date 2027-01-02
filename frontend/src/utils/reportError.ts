import { ApiError, apiUrl } from '../api/client';
import { routePattern } from './routePattern';
import { isReloading } from './staleChunks';

/*
  Tells the server about errors nobody expected (POST /client-errors), so a
  crash in somebody's browser doesn't stay a secret. What is sent: the kind
  of error, its message and stack, the page's route PATTERN and the version.
  Never the address, who you are, or anything from a form.
*/
const MAX_REPORTS = 5; // per page load: a broken page can fail on every frame
const sent = new Set<string>();

// Whatever a browser calls "no connection" and "that file is gone".
const NO_CONNECTION = /^(Failed to fetch|NetworkError when attempting|Load failed|fetch failed|The network connection was lost)/;
const CHUNK = /dynamically imported module|Importing a module script failed|Unable to preload CSS/i;
const NOISE = /^ResizeObserver loop/;

const enabled = () => import.meta.env.PROD || import.meta.env.VITE_REPORT_ERRORS === '1';

function isExpected(error: Error): boolean {
  if (error instanceof ApiError || error.name === 'AbortError' || NOISE.test(error.message)) return true;
  if (CHUNK.test(error.message)) return isReloading() || !navigator.onLine;
  return error instanceof TypeError && NO_CONNECTION.test(error.message);
}

/** Addresses of our pages can name a person ("/u/ada"): only our files stay. */
function withoutAddresses(text: string): string {
  const { origin } = window.location;
  return text.replace(/https?:\/\/[^\s)'"]+/g, (url) => {
    if (!url.startsWith(`${origin}/`)) return '(address)';
    const path = url.slice(origin.length).replace(/[?#][^:]*/, '');
    return /^\/(assets|src|node_modules)\//.test(path) ? path : '/(page)';
  });
}

/** Never throws, and does nothing in development unless VITE_REPORT_ERRORS=1. */
export function reportError(error: unknown): void {
  try {
    if (!enabled() || sent.size >= MAX_REPORTS || !(error instanceof Error) || isExpected(error)) return;
    const message = withoutAddresses(error.message).slice(0, 1000);
    const stack = withoutAddresses(error.stack ?? '').slice(0, 8000);
    const key = `${error.name}|${message}|${stack.slice(0, 300)}`;
    if (sent.has(key)) return;
    sent.add(key);
    void fetch(apiUrl('/client-errors'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: /^[A-Za-z][\w.]{0,59}$/.test(error.name) ? error.name : 'Error',
        message,
        stack,
        page: routePattern(window.location.pathname),
        version: import.meta.env.VITE_COMMIT ?? '',
      }),
      credentials: 'omit',
      keepalive: true, // also when the page is being left
    }).catch(() => {});
  } catch {
    // An error while reporting an error helps nobody.
  }
}

/** Errors no React component caught. Browser extensions run in the page too:
    their errors have no file of ours in the stack, and aren't ours to fix. */
export function installErrorReporting(): () => void {
  function ours(error: unknown) {
    const stack = error instanceof Error ? (error.stack ?? '') : '';
    if (stack.includes(`${window.location.origin}/`) && !/-extension:\/\//.test(stack)) reportError(error);
  }
  const onError = (event: ErrorEvent) => ours(event.error);
  const onRejection = (event: PromiseRejectionEvent) => ours(event.reason);
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}

/** For tests: a new page load. */
export function forgetReports(): void {
  sent.clear();
}
