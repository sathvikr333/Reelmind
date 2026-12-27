import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from '../api/client';
import { settingsDto } from '../test/fixtures';
import { renderApp, signedIn } from '../test/render';
import { API, server } from '../test/server';
import { usePreferences } from './preferencesContext';

const KEY = 'reelmind.preferences';
const root = document.documentElement;

function Probe() {
  const { preferences, status, update } = usePreferences();
  const [failed, setFailed] = useState(false);
  return (
    <>
      <p>status {status}</p>
      <p>autoplay {String(preferences.autoplayTrailers)}</p>
      <p>genres {preferences.favouriteGenres.join(',') || 'none'}</p>
      {failed && <p>save failed</p>}
      <button type="button" onClick={() => update({ autoplayTrailers: false }).catch(() => setFailed(true))}>
        no autoplay
      </button>
      <button type="button" onClick={() => void update({ reduceMotion: true })}>
        calm
      </button>
    </>
  );
}

afterEach(() => {
  endSession();
  root.removeAttribute('data-reduce-motion');
});

describe('preferences', () => {
  it('a guest keeps them in this browser, and reduce motion applies at once', async () => {
    renderApp(<Probe />);
    await userEvent.click(screen.getByRole('button', { name: 'no autoplay' }));
    await userEvent.click(screen.getByRole('button', { name: 'calm' }));
    expect(screen.getByText('autoplay false')).toBeInTheDocument();
    expect(root).toHaveAttribute('data-reduce-motion');
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ autoplayTrailers: false, reduceMotion: true });
  });

  it('a member’s come from the server, and only the changed one is sent', async () => {
    signedIn();
    const sent: unknown[] = [];
    server.use(
      http.get(`${API}/me/settings`, () => HttpResponse.json(settingsDto({ favourite_genres: ['Horror'] }))),
      http.patch(`${API}/me/settings/preferences`, async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(settingsDto().preferences);
      }),
    );
    renderApp(<Probe />);
    await screen.findByText('genres Horror');
    await userEvent.click(screen.getByRole('button', { name: 'no autoplay' }));
    expect(screen.getByText('autoplay false')).toBeInTheDocument();
    await waitFor(() => expect(sent).toEqual([{ autoplay_trailers: false }]));
  });

  it('a failed save is undone and reported', async () => {
    signedIn();
    server.use(http.patch(`${API}/me/settings/preferences`, () => new HttpResponse(null, { status: 500 })));
    renderApp(<Probe />);
    await screen.findByText('status ready');
    await userEvent.click(screen.getByRole('button', { name: 'no autoplay' }));
    await screen.findByText('save failed');
    expect(screen.getByText('autoplay true')).toBeInTheDocument();
  });

  it('what this browser had saved moves to the account once', async () => {
    localStorage.setItem(KEY, JSON.stringify({ favouriteGenres: ['Drama'], autoplayTrailers: true, hideSpoilers: true }));
    signedIn();
    const sent: unknown[] = [];
    server.use(
      http.patch(`${API}/me/settings/preferences`, async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(settingsDto({ favourite_genres: ['Drama'] }).preferences);
      }),
    );
    renderApp(<Probe />);
    await screen.findByText('genres Drama');
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
    expect(sent).toEqual([{ favourite_genres: ['Drama'] }]);
  });
});
