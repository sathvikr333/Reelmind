import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { toSessionUser } from '../api/auth';
import { endSession } from '../api/client';
import { toMovie } from '../api/movies';
import { WatchlistPage } from '../pages/WatchlistPage';
import { authBody, deferred, movieDto } from '../test/fixtures';
import { renderApp, signedIn } from '../test/render';
import { API, server } from '../test/server';
import { useAuth } from './authContext';
import { useWatchlist } from './watchlistContext';

const GUEST = 'reelmind.watchlist';
const PENDING = 'reelmind.watchlistPending';
const stored = (key: string) => JSON.parse(localStorage.getItem(key) ?? 'null') as unknown;
const guestList = (ids: number[]) => localStorage.setItem(GUEST, JSON.stringify(ids));
const noContent = () => new HttpResponse(null, { status: 204 });

afterEach(() => endSession());

function Probe() {
  const { ids, status, retry, toggle } = useWatchlist();
  const { signOut, signIn } = useAuth();
  return (
    <>
      <p data-testid="list">{`${status}:${ids.join(',')}`}</p>
      <button type="button" onClick={retry}>
        retry sync
      </button>
      <button type="button" onClick={() => toggle(toMovie(movieDto(9)))}>
        toggle 9
      </button>
      <button type="button" onClick={signOut}>
        out
      </button>
      <button type="button" onClick={() => signIn(toSessionUser(authBody(2, 'bob').user))}>
        in
      </button>
    </>
  );
}

describe('merging the guest list into the account', () => {
  it('drops only the ids that were saved (or no longer exist), and retries the rest', async () => {
    guestList([1, 2, 3]);
    signedIn();
    let healthy = false;
    const puts: string[] = [];
    server.use(
      http.put(`${API}/me/watchlist/:id`, ({ params }) => {
        puts.push(String(params.id));
        if (params.id === '2' && !healthy) return new HttpResponse(null, { status: 500 });
        if (params.id === '3') return new HttpResponse(null, { status: 404 });
        return noContent();
      }),
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([movieDto(1)])),
    );
    renderApp(<Probe />);
    await waitFor(() => expect(screen.getByTestId('list')).toHaveTextContent('ready:1'));
    expect(stored(GUEST)).toEqual([]);
    expect(stored(PENDING)).toEqual({ '1': [2] });

    healthy = true;
    puts.length = 0;
    await userEvent.click(screen.getByRole('button', { name: 'retry sync' }));
    await waitFor(() => expect(stored(PENDING)).toEqual({}));
    expect(puts).toEqual(['2']);
  });

  it('sends each id once even when effects run twice', async () => {
    guestList([1, 2]);
    signedIn();
    const puts: string[] = [];
    server.use(
      http.put(`${API}/me/watchlist/:id`, ({ params }) => (puts.push(String(params.id)), noContent())),
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
    );
    renderApp(
      <StrictMode>
        <Probe />
      </StrictMode>,
    );
    await waitFor(() => expect(screen.getByTestId('list')).toHaveTextContent('ready:'));
    expect(puts.sort()).toEqual(['1', '2']);
  });

  it('never carries one account’s merge over to the next account', async () => {
    guestList([1, 2]);
    signedIn();
    const gate = deferred();
    const puts: string[] = [];
    server.use(
      http.put(`${API}/me/watchlist/:id`, async ({ params, request }) => {
        puts.push(`${request.headers.get('authorization')} ${params.id}`);
        await gate.promise;
        return noContent();
      }),
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.post(`${API}/auth/logout`, noContent),
    );
    renderApp(<Probe />);
    await waitFor(() => expect(puts).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'out' }));
    server.use(http.post(`${API}/auth/login`, () => HttpResponse.json(authBody(2, 'bob'))));
    await userEvent.click(screen.getByRole('button', { name: 'in' }));
    gate.resolve();
    await waitFor(() => expect(screen.getByTestId('list')).toHaveTextContent('ready:'));
    expect(puts).toHaveLength(1);
    expect(Object.keys(stored(PENDING) as object)).not.toContain('2');
  });
});

describe('the watchlist page', () => {
  it('renders a signed-in list from one request', async () => {
    signedIn();
    const calls: string[] = [];
    server.use(
      http.get(`${API}/me/watchlist`, () => (calls.push('list'), HttpResponse.json([movieDto(1), movieDto(2)]))),
      http.get(`${API}/movies/:id`, () => (calls.push('film'), HttpResponse.json(movieDto(1)))),
    );
    renderApp(<WatchlistPage />);
    expect(await screen.findByRole('heading', { name: 'Film 2' })).toBeInTheDocument();
    expect(calls).toEqual(['list']);
  });

  it('never says "empty" when loading failed, and can retry', async () => {
    signedIn();
    server.use(http.get(`${API}/me/watchlist`, () => new HttpResponse(null, { status: 500 })));
    renderApp(<WatchlistPage />);
    const again = await screen.findByRole('button', { name: /try again/i });
    expect(screen.queryByText(/empty reel/i)).not.toBeInTheDocument();
    server.use(http.get(`${API}/me/watchlist`, () => HttpResponse.json([movieDto(4)])));
    await userEvent.click(again);
    expect(await screen.findByRole('heading', { name: 'Film 4' })).toBeInTheDocument();
  });

  it('shows a film added after the list loaded', async () => {
    signedIn();
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.put(`${API}/me/watchlist/9`, noContent),
    );
    renderApp(
      <>
        <Probe />
        <WatchlistPage />
      </>,
    );
    await screen.findByText(/empty reel/i);
    await userEvent.click(screen.getByRole('button', { name: 'toggle 9' }));
    expect(screen.getByTestId('list')).toHaveTextContent('ready:9');
    expect(screen.getByText('1 film to watch')).toBeInTheDocument();
  });

  it('still shows a guest the films that load when one request fails', async () => {
    guestList([1, 2]);
    server.use(
      http.get(`${API}/movies/1`, () => HttpResponse.json(movieDto(1))),
      http.get(`${API}/movies/2`, () => new HttpResponse(null, { status: 500 })),
    );
    renderApp(<WatchlistPage />);
    expect(await screen.findByRole('heading', { name: 'Film 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });

  it('a guest’s films stay on screen while the list changes, and are fetched once', async () => {
    guestList([1, 2]);
    const asked: string[] = [];
    const slow = deferred();
    server.use(
      http.get(`${API}/movies/:id`, async ({ params }) => {
        asked.push(String(params.id));
        if (params.id === '9') await slow.promise;
        return HttpResponse.json(movieDto(Number(params.id)));
      }),
    );
    renderApp(
      <>
        <Probe />
        <WatchlistPage />
      </>,
    );
    await screen.findByRole('heading', { name: 'Film 2' });
    await userEvent.click(screen.getByRole('button', { name: 'toggle 9' }));
    expect(screen.getByRole('heading', { name: 'Film 1' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Film 2' })).toBeInTheDocument();
    slow.resolve();
    expect(await screen.findByRole('heading', { name: 'Film 9' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Remove Film 1 from watchlist' }));
    expect(screen.queryByRole('heading', { name: 'Film 1' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Film 2' })).toBeInTheDocument();
    expect(asked.sort()).toEqual(['1', '2', '9']);
  });

  it('"Try again" asks only for the guest films that failed', async () => {
    guestList([1, 2]);
    const asked: string[] = [];
    let healthy = false;
    server.use(
      http.get(`${API}/movies/:id`, ({ params }) => {
        asked.push(String(params.id));
        if (params.id === '2' && !healthy) return new HttpResponse(null, { status: 500 });
        return HttpResponse.json(movieDto(Number(params.id)));
      }),
    );
    renderApp(<WatchlistPage />);
    const again = await screen.findByRole('button', { name: /try again/i });
    healthy = true;
    asked.length = 0;
    await userEvent.click(again);
    expect(await screen.findByRole('heading', { name: 'Film 2' })).toBeInTheDocument();
    expect(asked).toEqual(['2']);
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
  });

  it('says so when a change could not be saved, until the next click', async () => {
    signedIn();
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.put(`${API}/me/watchlist/9`, () => new HttpResponse(null, { status: 500 })),
    );
    renderApp(<Probe />, { toasts: true });
    await waitFor(() => expect(screen.getByTestId('list')).toHaveTextContent('ready:'));
    await userEvent.click(screen.getByRole('button', { name: 'toggle 9' }));
    const message = 'Film 9 could not be added to your watchlist.';
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByTestId('list')).toHaveTextContent(/^ready:$/);
    server.use(http.put(`${API}/me/watchlist/9`, noContent));
    await userEvent.click(screen.getByRole('button', { name: 'toggle 9' }));
    expect(screen.queryByText(message)).not.toBeInTheDocument();
  });

  it('keeps the server’s order of requests when toggled quickly', async () => {
    signedIn();
    const gate = deferred();
    const log: string[] = [];
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.put(`${API}/me/watchlist/9`, async () => {
        await gate.promise;
        log.push('put');
        return noContent();
      }),
      http.delete(`${API}/me/watchlist/9`, () => (log.push('delete'), noContent())),
    );
    renderApp(<Probe />);
    await waitFor(() => expect(screen.getByTestId('list')).toHaveTextContent('ready:'));
    await userEvent.click(screen.getByRole('button', { name: 'toggle 9' }));
    await userEvent.click(screen.getByRole('button', { name: 'toggle 9' }));
    gate.resolve();
    await waitFor(() => expect(log).toEqual(['put', 'delete']));
    expect(screen.getByTestId('list')).toHaveTextContent(/^ready:$/);
  });
});

describe('signing back in', () => {
  it('shows the server’s list, not changes left over from the earlier session', async () => {
    signedIn(2, 'bob');
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.put(`${API}/me/watchlist/9`, noContent),
      http.post(`${API}/auth/logout`, noContent),
      http.post(`${API}/auth/login`, () => HttpResponse.json(authBody(2, 'bob'))),
    );
    renderApp(<Probe />);
    await waitFor(() => expect(screen.getByTestId('list')).toHaveTextContent('ready:'));
    await userEvent.click(screen.getByRole('button', { name: 'toggle 9' }));
    await userEvent.click(screen.getByRole('button', { name: 'out' }));
    // Meanwhile film 9 was removed on another device.
    server.use(http.get(`${API}/me/watchlist`, () => HttpResponse.json([movieDto(3)])));
    await userEvent.click(screen.getByRole('button', { name: 'in' }));
    await waitFor(() => expect(screen.getByTestId('list')).toHaveTextContent(/^ready:3$/));
  });
});
