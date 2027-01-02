import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import app from '../App.tsx?raw';
import { API, server } from '../test/server';
import { forgetReports, installErrorReporting, reportError } from './reportError';
import { ROUTES, routePattern } from './routePattern';

interface Report {
  kind: string;
  message: string;
  stack: string;
  page: string;
  version: string;
}
let reports: Report[];
let requests: Request[];
const settled = () => new Promise((done) => setTimeout(done, 30));

/** An error as our own bundle would throw it. */
function ours(message: string, name = 'TypeError') {
  const error = name === 'TypeError' ? new TypeError(message) : new Error(message);
  error.name = name;
  error.stack = `${name}: ${message}\n    at Card (${window.location.origin}/assets/index-a1.js:1:2)`;
  return error;
}

beforeEach(() => {
  reports = [];
  requests = [];
  forgetReports();
  vi.stubEnv('VITE_REPORT_ERRORS', '1');
  server.use(
    http.post(`${API}/client-errors`, async ({ request }) => {
      requests.push(request.clone());
      reports.push((await request.json()) as Report);
      return new HttpResponse(null, { status: 204 });
    }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  window.history.replaceState(null, '', '/');
});

describe('reporting an error', () => {
  it('says what broke and on which kind of page, never whose page', async () => {
    window.history.replaceState(null, '', '/u/alice/stats?year=2020');
    reportError(ours(`x is undefined at ${window.location.href}`));
    await settled();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ kind: 'TypeError', page: '/u/:username/stats', version: '' });
    expect(reports[0].stack).toContain('/assets/index-a1.js:1:2');
    expect(JSON.stringify(reports[0])).not.toContain('alice');
    expect(requests[0].credentials).toBe('omit');
    expect(requests[0].headers.get('authorization')).toBeNull();
  });

  it('fits what the server accepts', async () => {
    reportError(ours('m'.repeat(3000), 'not a class name!'));
    await settled();
    expect(reports[0].kind).toBe('Error');
    expect(reports[0].message).toHaveLength(1000);
    expect(reports[0].stack.length).toBeLessThanOrEqual(8000);
  });

  it('sends the same error once, and five at most', async () => {
    reportError(ours('same'));
    reportError(ours('same'));
    for (let i = 0; i < 9; i++) reportError(ours(`other ${i}`));
    await settled();
    expect(reports).toHaveLength(5);
  });

  it.each([
    ['an answer from the API', new ApiError(500, 'x')],
    ['an aborted request', new DOMException('stop', 'AbortError')],
    ['no connection', new TypeError('Failed to fetch')],
    ['ResizeObserver', new Error('ResizeObserver loop completed with undelivered notifications.')],
    ['not an error at all', 'text'],
  ])('ignores %s', async (_, error) => {
    reportError(error);
    await settled();
    expect(reports).toEqual([]);
  });

  it('is silent in development, and never throws', async () => {
    vi.stubEnv('VITE_REPORT_ERRORS', '');
    reportError(ours('a'));
    vi.stubEnv('VITE_REPORT_ERRORS', '1');
    server.use(http.post(`${API}/client-errors`, () => HttpResponse.error()));
    expect(() => reportError(ours('b'))).not.toThrow();
    await settled();
    expect(reports).toEqual([]);
  });
});

describe('errors nobody caught', () => {
  let stop = () => {};
  beforeEach(() => {
    stop = installErrorReporting();
  });
  afterEach(() => stop());
  const uncaught = (error: unknown) => window.dispatchEvent(new ErrorEvent('error', { error }));

  it('come from both events', async () => {
    uncaught(ours('one'));
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: ours('two') }));
    await settled();
    expect(reports.map((r) => r.message)).toEqual(['one', 'two']);
  });

  it('are left alone when a browser extension made them', async () => {
    const alien = new Error('theirs');
    alien.stack = 'Error: theirs\n    at chrome-extension://abc/inject.js:1:1';
    const mixed = ours('through our code');
    mixed.stack += '\n    at chrome-extension://abc/inject.js:1:1';
    uncaught(alien);
    uncaught(mixed);
    uncaught(null); // "Script error." from another origin
    await settled();
    expect(reports).toEqual([]);
  });
});

describe('route patterns', () => {
  it('know every route of the app', () => {
    const inApp = [...app.matchAll(/<Route path="([^"*]+)"/g)].map(([, path]) => `/${path}`);
    expect(inApp.length).toBeGreaterThan(10);
    expect(ROUTES.filter((route) => route !== '/').toSorted()).toEqual(inApp.toSorted());
  });

  it('match a real address', () => {
    expect(routePattern('/')).toBe('/');
    expect(routePattern('/u/alice')).toBe('/u/:username');
    expect(routePattern('/groups/discover')).toBe('/groups/discover');
    expect(routePattern('/groups/12/films')).toBe('/groups/:id/:section?');
    expect(routePattern('/nonsense/x')).toBe('*');
  });
});
