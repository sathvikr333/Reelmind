import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { finishSignOut, login } from '../api/auth';
import { endSession } from '../api/client';
import { authBody, deferred } from '../test/fixtures';
import { renderApp } from '../test/render';
import { API, server } from '../test/server';
import { useAuth } from './authContext';

function Who() {
  const { user, checking, signOut } = useAuth();
  return (
    <>
      <p>{checking ? 'checking' : (user?.name ?? 'guest')}</p>
      <button type="button" onClick={signOut}>
        out
      </button>
    </>
  );
}

const hint = () => localStorage.setItem('reelmind.hasSession', '1');

afterEach(() => {
  endSession();
  vi.useRealTimers();
});

describe('session on app start', () => {
  it('tries three times, then shows "reconnecting" instead of signing out', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    hint();
    let calls = 0;
    server.use(http.post(`${API}/auth/refresh`, () => (calls++, new HttpResponse(null, { status: 503 }))));
    renderApp(<Who />);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(calls).toBe(3);
    expect(screen.getByText(/reconnecting/i)).toBeInTheDocument();
    expect(localStorage.getItem('reelmind.hasSession')).toBe('1');

    // The retry button brings the session back.
    server.use(http.post(`${API}/auth/refresh`, () => HttpResponse.json(authBody())));
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('ada')).toBeInTheDocument();
    expect(screen.queryByText(/reconnecting/i)).not.toBeInTheDocument();
  });

  it('recovers when the browser comes back online', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    hint();
    server.use(http.post(`${API}/auth/refresh`, () => HttpResponse.error()));
    renderApp(<Who />);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    server.use(http.post(`${API}/auth/refresh`, () => HttpResponse.json(authBody())));
    act(() => void window.dispatchEvent(new Event('online')));
    expect(await screen.findByText('ada')).toBeInTheDocument();
  });

  it('is a guest after a 401', async () => {
    hint();
    server.use(http.post(`${API}/auth/refresh`, () => new HttpResponse(null, { status: 401 })));
    renderApp(<Who />);
    expect(await screen.findByText('guest')).toBeInTheDocument();
    expect(screen.queryByText(/reconnecting/i)).not.toBeInTheDocument();
  });
});

describe('a sign-out the server did not hear about', () => {
  const PENDING = 'reelmind.signOutPending';

  it('is finished later, when the browser is back online', async () => {
    hint();
    let calls = 0;
    server.use(
      http.post(`${API}/auth/refresh`, () => HttpResponse.json(authBody())),
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.post(`${API}/auth/logout`, () => (calls++, HttpResponse.error())),
    );
    renderApp(<Who />);
    await screen.findByText('ada');
    await userEvent.click(screen.getByRole('button', { name: 'out' }));
    expect(screen.getByText('guest')).toBeInTheDocument(); // here at once
    await waitFor(() => expect(calls).toBe(1));
    expect(localStorage.getItem(PENDING)).toBe('1');

    server.use(http.post(`${API}/auth/logout`, () => new HttpResponse(null, { status: 204 })));
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(localStorage.getItem(PENDING)).toBeNull());
  });

  it('is finished on the next visit, without restoring the session', async () => {
    localStorage.setItem(PENDING, '1');
    const asked: string[] = [];
    server.use(
      http.post(`${API}/auth/:what`, ({ params }) => {
        asked.push(String(params.what));
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderApp(<Who />);
    await waitFor(() => expect(localStorage.getItem(PENDING)).toBeNull());
    expect(asked).toEqual(['logout']);
    expect(screen.getByText('guest')).toBeInTheDocument();
  });

  it('is dropped if someone signed in while it was waiting its turn', async () => {
    localStorage.setItem(PENDING, '1');
    const turn = deferred();
    // jsdom has no Web Locks: a stand-in that lets go when we say so.
    vi.stubGlobal('navigator', {
      ...navigator,
      locks: { request: (_name: string, run: () => Promise<unknown>) => turn.promise.then(run) },
    });
    let logouts = 0;
    server.use(http.post(`${API}/auth/logout`, () => (logouts++, new HttpResponse(null, { status: 204 }))));
    const finishing = finishSignOut();
    localStorage.removeItem(PENDING); // what a sign-in does
    turn.resolve();
    await finishing;
    vi.unstubAllGlobals();
    expect(logouts).toBe(0);
  });

  it('is forgotten after signing in again, so the new session is not ended', async () => {
    localStorage.setItem(PENDING, '1');
    let logouts = 0;
    server.use(
      http.post(`${API}/auth/login`, () => HttpResponse.json(authBody())),
      http.post(`${API}/auth/logout`, () => (logouts++, new HttpResponse(null, { status: 204 }))),
    );
    await login('ada@example.com', 'a long password');
    await finishSignOut();
    expect(localStorage.getItem(PENDING)).toBeNull();
    expect(logouts).toBe(0);
  });
});

describe('other tabs', () => {
  const otherTab = (message: object) => {
    const channel = new BroadcastChannel('reelmind-auth');
    channel.postMessage(message);
    channel.close();
  };

  it('follows a sign-in as somebody else, and a sign-out', async () => {
    hint();
    server.use(
      http.post(`${API}/auth/refresh`, () => HttpResponse.json(authBody())),
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
    );
    renderApp(<Who />);
    await screen.findByText('ada');

    server.use(http.post(`${API}/auth/refresh`, () => HttpResponse.json(authBody(2, 'bob'))));
    otherTab({ type: 'signed-in', userId: 2 });
    expect(await screen.findByText('bob')).toBeInTheDocument();

    otherTab({ type: 'signed-out' });
    expect(await screen.findByText('guest')).toBeInTheDocument();
  });

  it('is told when this tab signs out, without any token', async () => {
    hint();
    server.use(
      http.post(`${API}/auth/refresh`, () => HttpResponse.json(authBody())),
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.post(`${API}/auth/logout`, () => new HttpResponse(null, { status: 204 })),
    );
    const heard: unknown[] = [];
    const channel = new BroadcastChannel('reelmind-auth');
    channel.onmessage = (event) => heard.push(event.data);
    renderApp(<Who />);
    await screen.findByText('ada');
    await userEvent.click(screen.getByRole('button', { name: 'out' }));
    await waitFor(() => expect(heard).toEqual([{ type: 'signed-out' }]));
    channel.close();
  });
});
