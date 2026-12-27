import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from '../../api/client';
import { toMovie } from '../../api/movies';
import { useAuth } from '../../context/authContext';
import { MovieDetailsPage } from '../../pages/MovieDetailsPage';
import { movieDto, settingsDto } from '../../test/fixtures';
import { renderApp, signedIn } from '../../test/render';
import { API, server } from '../../test/server';
import { TrailerModal } from '../TrailerModal/TrailerModal';
import { SpoilerText } from './SpoilerText';

afterEach(() => endSession());

describe('spoilers', () => {
  it('the words are not in the page until the button is pressed', async () => {
    renderApp(<SpoilerText text="He was dead all along" hasSpoilers />);
    expect(screen.queryByText(/dead all along/)).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('dead all along');
    await userEvent.click(screen.getByRole('button', { name: 'Show review' }));
    expect(screen.getByText('He was dead all along')).toHaveFocus();
  });

  it('shows everything when the preference is off, or there are no spoilers', () => {
    localStorage.setItem('reelmind.preferences', JSON.stringify({ hideSpoilers: false }));
    renderApp(
      <>
        <SpoilerText text="twist" hasSpoilers />
        <SpoilerText text="plain" hasSpoilers={false} />
      </>,
    );
    expect(screen.getByText('twist')).toBeInTheDocument();
    expect(screen.getByText('plain')).toBeInTheDocument();
  });

  it('film page: others’ spoilers are hidden, and changing only your flag can be saved', async () => {
    signedIn();
    const review = (id: number, username: string, body: string, spoilers: boolean) => ({
      id,
      movie_id: 1,
      body,
      created_at: '2026-01-01T10:00:00Z',
      updated_at: '2026-01-01T10:00:00Z',
      username,
      author_rating: null,
      has_spoilers: spoilers,
    });
    const sent: unknown[] = [];
    server.use(
      http.get(`${API}/movies/1`, () => HttpResponse.json(movieDto(1))),
      http.get(`${API}/movies/1/similar`, () => HttpResponse.json([])),
      http.get(`${API}/movies/1/reviews`, () =>
        HttpResponse.json({ items: [review(2, 'zed', 'The butler did it', true)], next_cursor: null, total: 1 }),
      ),
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.get(`${API}/movies/1/me`, () =>
        HttpResponse.json({
          rating: null,
          reaction: null,
          review: review(1, 'ada', 'Mine', false),
          times_watched: 0,
          last_watched_on: null,
        }),
      ),
      http.patch(`${API}/reviews/1`, async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(review(1, 'ada', 'Mine', true));
      }),
    );
    renderApp(<MovieDetailsPage />, { at: '/movie/1', path: '/movie/:id' });
    expect(await screen.findByRole('button', { name: 'Show review by zed' }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByText('The butler did it')).not.toBeInTheDocument();

    const save = await screen.findByRole('button', { name: 'Save changes' });
    expect(save).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Contains spoilers' }));
    await userEvent.click(save);
    await waitFor(() => expect(sent).toEqual([{ body: 'Mine', has_spoilers: true }]));
  });
});

describe('trailer', () => {
  const movie = toMovie(movieDto(1, { trailer_key: 'abc' }));
  const source = () => screen.getByTitle('Film 1 trailer').getAttribute('src');

  it('autoplays by default', () => {
    renderApp(<TrailerModal movie={movie} onClose={() => {}} />);
    expect(source()).toContain('autoplay=1');
  });

  it('does not when you turned it off', async () => {
    signedIn();
    server.use(http.get(`${API}/me/settings`, () => HttpResponse.json(settingsDto({ autoplay_trailers: false }))));
    renderApp(<TrailerModal movie={movie} onClose={() => {}} />);
    await waitFor(() => expect(source()).toContain('autoplay=0'));
  });
});

function SignOut() {
  const { signOut } = useAuth();
  return (
    <button type="button" onClick={signOut}>
      leave
    </button>
  );
}

describe('review list', () => {
  it('is fetched again for another viewer, never keeping the previous one', async () => {
    signedIn();
    server.use(
      http.get(`${API}/movies/1`, () => HttpResponse.json(movieDto(1))),
      http.get(`${API}/movies/1/similar`, () => HttpResponse.json([])),
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.get(`${API}/movies/1/me`, () =>
        HttpResponse.json({ rating: null, reaction: null, review: null, times_watched: 0, last_watched_on: null }),
      ),
      http.post(`${API}/auth/logout`, () => new HttpResponse(null, { status: 204 })),
      // What you get depends on who asks.
      http.get(`${API}/movies/1/reviews`, ({ request }) => {
        const body = request.headers.get('authorization') ? 'For connections only' : 'For everyone';
        const item = { id: 2, movie_id: 1, body, username: 'zed', author_rating: null };
        const dates = { created_at: '2026-01-01T10:00:00Z', updated_at: '2026-01-01T10:00:00Z' };
        return HttpResponse.json({ items: [{ ...item, ...dates }], next_cursor: null, total: 1 });
      }),
    );
    renderApp(
      <>
        <MovieDetailsPage />
        <SignOut />
      </>,
      { at: '/movie/1', path: '/movie/:id' },
    );
    expect(await screen.findByText('For connections only', {}, { timeout: 5000 })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'leave' }));
    expect(screen.queryByText('For connections only')).not.toBeInTheDocument();
    expect(await screen.findByText('For everyone')).toBeInTheDocument();
  });
});
