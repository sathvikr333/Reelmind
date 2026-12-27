import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authBody } from '../test/fixtures';
import { API, server } from '../test/server';
import { ApiError, REQUEST_TIMEOUT_MS, apiRequest, endSession, onSession, refreshSession, startSession, type SessionEvent } from './client';

const superseded = () => HttpResponse.json({ detail: 'Lost the race.', code: 'refresh_superseded' }, { status: 409 });

let stop: (() => void) | undefined;
function events() {
  const seen: SessionEvent['type'][] = [];
  stop = onSession((e) => seen.push(e.type));
  return seen;
}

afterEach(() => {
  stop?.();
  endSession();
  vi.useRealTimers();
});

describe('refreshSession', () => {
  it('reports ok with the session', async () => {
    server.use(http.post(`${API}/auth/refresh`, () => HttpResponse.json(authBody())));
    await expect(refreshSession()).resolves.toMatchObject({ status: 'ok', session: { user: { id: 1 } } });
  });

  it('treats only 401 as signed out: clears the hint and says so', async () => {
    localStorage.setItem('reelmind.hasSession', '1');
    const seen = events();
    server.use(http.post(`${API}/auth/refresh`, () => new HttpResponse(null, { status: 401 })));
    await expect(refreshSession()).resolves.toEqual({ status: 'unauthenticated' });
    expect(localStorage.getItem('reelmind.hasSession')).toBeNull();
    expect(seen).toEqual(['expired']);
  });

  it.each([500, 503, 429, 409])('keeps the hint on %i', async (status) => {
    localStorage.setItem('reelmind.hasSession', '1');
    server.use(http.post(`${API}/auth/refresh`, () => new HttpResponse(null, { status })));
    await expect(refreshSession()).resolves.toEqual({ status: 'unavailable' });
    expect(localStorage.getItem('reelmind.hasSession')).toBe('1');
  });

  it('keeps the hint on a network error', async () => {
    localStorage.setItem('reelmind.hasSession', '1');
    server.use(http.post(`${API}/auth/refresh`, () => HttpResponse.error()));
    await expect(refreshSession()).resolves.toEqual({ status: 'unavailable' });
    expect(localStorage.getItem('reelmind.hasSession')).toBe('1');
  });

  it('retries after losing a refresh race (409 refresh_superseded)', async () => {
    let calls = 0;
    server.use(http.post(`${API}/auth/refresh`, () => (++calls === 1 ? superseded() : HttpResponse.json(authBody()))));
    await expect(refreshSession()).resolves.toMatchObject({ status: 'ok' });
    expect(calls).toBe(2);
  });

  it('gives up after two retries of a lost race', async () => {
    let calls = 0;
    server.use(http.post(`${API}/auth/refresh`, () => (calls++, superseded())));
    await expect(refreshSession()).resolves.toEqual({ status: 'unavailable' });
    expect(calls).toBe(3);
  });

  it('runs inside the cross-tab lock when the browser has one', async () => {
    const request = vi.fn((_name: string, run: () => Promise<unknown>) => run());
    vi.stubGlobal('navigator', { ...navigator, locks: { request } });
    server.use(http.post(`${API}/auth/refresh`, () => HttpResponse.json(authBody())));
    await refreshSession();
    expect(request).toHaveBeenCalledWith('reelmind-refresh', expect.any(Function));
  });

  it('ignores an answer that arrives after sign-out', async () => {
    server.use(http.post(`${API}/auth/refresh`, () => HttpResponse.json(authBody())));
    const seen = events();
    const pending = refreshSession();
    endSession();
    await expect(pending).resolves.toEqual({ status: 'unavailable' });
    expect(seen).toEqual([]);
  });
});

describe('apiRequest', () => {
  it('carries code and requestId from the error body', async () => {
    server.use(
      http.get(`${API}/x`, () =>
        HttpResponse.json({ detail: 'Nope.', code: 'nope', errors: [], request_id: 'r-1' }, { status: 422 }),
      ),
    );
    await expect(apiRequest('/x')).rejects.toMatchObject({ status: 422, message: 'Nope.', code: 'nope', requestId: 'r-1' });
  });

  it('gives up after the time limit', async () => {
    vi.useFakeTimers();
    server.use(http.get(`${API}/slow`, () => new Promise<never>(() => {})));
    const result = apiRequest('/slow').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    const error = await result;
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'timeout' });
  });

  it('does not replay a write when the refresh returns a different user', async () => {
    startSession('old', 1);
    let writes = 0;
    const seen = events();
    server.use(
      http.put(`${API}/me/watchlist/5`, () => (writes++, new HttpResponse(null, { status: 401 }))),
      http.post(`${API}/auth/refresh`, () => HttpResponse.json(authBody(2, 'bob'))),
    );
    await expect(apiRequest('/me/watchlist/5', { method: 'PUT' })).rejects.toMatchObject({ code: 'session_changed' });
    expect(writes).toBe(1);
    expect(seen).toContain('refreshed');
  });

  it('replays once with the new token for the same user', async () => {
    startSession('old', 1);
    server.use(
      http.get(`${API}/me/watchlist`, ({ request }) =>
        request.headers.get('authorization') === 'Bearer token-1'
          ? HttpResponse.json([])
          : new HttpResponse(null, { status: 401 }),
      ),
      http.post(`${API}/auth/refresh`, () => HttpResponse.json(authBody())),
    );
    await expect(apiRequest('/me/watchlist')).resolves.toEqual([]);
  });

  it('does not call an unreachable refresh "signed out"', async () => {
    startSession('old', 1);
    server.use(
      http.get(`${API}/me/watchlist`, () => new HttpResponse(null, { status: 401 })),
      http.post(`${API}/auth/refresh`, () => new HttpResponse(null, { status: 503 })),
    );
    await expect(apiRequest('/me/watchlist')).rejects.toMatchObject({ code: 'session_unavailable' });
  });
});
