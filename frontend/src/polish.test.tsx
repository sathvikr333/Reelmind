/* Loading, saving and pictures: what you see while waiting, or when it fails. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { endSession } from './api/client';
import { toMovie } from './api/movies';
import { AppShell } from './components/AppShell/AppShell';
import { Filters } from './components/Filters/Filters';
import { Hero } from './components/Hero/Hero';
import { MovieCard } from './components/MovieCard/MovieCard';
import { MovieRow } from './components/MovieRow/MovieRow';
import { Reviews } from './components/Reviews/Reviews';
import { useFilmActivity } from './hooks/useFilmActivity';
import { UserPage } from './pages/UserPage';
import { deferred, movieDto, statsDto } from './test/fixtures';
import { renderApp, signedIn } from './test/render';
import { API, server } from './test/server';

afterEach(() => endSession());

const fail = () => new HttpResponse(null, { status: 500 });

it('the score spread stays while your new rating is counted', async () => {
  signedIn();
  const gate = deferred();
  let asked = 0;
  const counts = (at: number) => HttpResponse.json({ counts: Array.from({ length: 10 }, (_, i) => Number(i + 1 === at)) });
  server.use(
    http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
    http.get(`${API}/movies/1/reviews`, () => HttpResponse.json({ items: [], next_cursor: null, total: 0 })),
    http.get(`${API}/movies/1/me`, () =>
      HttpResponse.json({ rating: 3, reaction: null, review: null, times_watched: 0, last_watched_on: null }),
    ),
    http.get(`${API}/movies/1/ratings`, async () => {
      if (++asked === 1) return counts(3);
      await gate.promise;
      return counts(8);
    }),
    http.put(`${API}/movies/1/rating`, () => HttpResponse.json(statsDto({ rating_avg: 8, rating_count: 1 }))),
  );
  const film = toMovie(movieDto(1, { rating_avg: 3, rating_count: 1 }));
  function Block() {
    return <Reviews movieId={1} movieTitle="Film 1" activity={useFilmActivity(film)} />;
  }
  renderApp(<Block />);
  const spread = await screen.findByRole('list', { name: /how people rated it/i });
  await screen.findByRole('button', { name: 'Clear' });
  const stars = screen.getByRole('radiogroup', { name: 'Your rating' });
  fireEvent.click(within(stars).getAllByRole('radio')[7]);
  await waitFor(() => expect(asked).toBe(2));
  expect(spread).toBeInTheDocument();
  expect(spread).toHaveTextContent('3 out of 10: 1 person');
  gate.resolve();
  await waitFor(() => expect(spread).toHaveTextContent('8 out of 10: 1 person'));
});

describe('a film card', () => {
  it('says in words that "watched" was not saved', async () => {
    signedIn();
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([movieDto(1)])),
      http.post(`${API}/me/diary`, fail),
    );
    renderApp(<MovieCard movie={toMovie(movieDto(1))} />, { toasts: true });
    await userEvent.click(await screen.findByRole('button', { name: 'Mark Film 1 as watched today' }));
    expect(await screen.findByText('Couldn’t log Film 1 as watched. Please try again.')).toBeInTheDocument();
  });

  it('shows the title card when the poster can’t be loaded', () => {
    const { container } = renderApp(<MovieCard movie={toMovie(movieDto(1, { poster_path: '/p.jpg' }))} />);
    fireEvent.error(screen.getByRole('img', { name: /film 1/i }));
    expect(screen.queryByRole('img', { name: /film 1/i })).not.toBeInTheDocument();
    expect(container.querySelector('.poster-fallback')).toHaveTextContent('Film 1');
  });
});

it.each([
  [true, 0],
  [false, 1],
])('the hero poster is only downloaded where it is shown (phone: %s)', (phone, images) => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone && query.includes('max-width: 820px'),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  const film = toMovie(movieDto(1, { poster_path: '/p.jpg', backdrop_path: '/b.jpg' }));
  const { container } = renderApp(<Hero movies={[film]} />);
  expect(container.querySelectorAll('img[src*="/p.jpg"]')).toHaveLength(images);
});

it('a row without films says so', () => {
  renderApp(<MovieRow number={1} title="Upcoming" movies={[]} />);
  expect(screen.getByText('No films here right now.')).toBeInTheDocument();
});

it('the genres can be asked for again', async () => {
  server.use(http.get(`${API}/genres`, fail));
  renderApp(<Filters />);
  const again = await screen.findByRole('button', { name: 'Try again' });
  server.use(http.get(`${API}/genres`, () => HttpResponse.json(['Drama'])));
  await userEvent.click(again);
  expect(await screen.findByRole('button', { name: 'Drama' })).toBeInTheDocument();
});

it('a diary entry is deleted once, however often you press', async () => {
  signedIn(1, 'zed');
  const gate = deferred();
  let deleted = 0;
  const counts = { films_watched: 1, diary_entries: 1, ratings: 0, reviews: 0, watchlist: 0, connections: 0 };
  const movie = { id: 1, title: 'Film 1', release_year: 2010, poster_path: null, runtime_minutes: 100 };
  server.use(
    http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
    http.get(`${API}/users/zed`, () =>
      HttpResponse.json({ username: 'zed', display_name: null, bio: null, joined: null, counts, visible: { watched: true } }),
    ),
    http.get(`${API}/users/zed/diary`, () =>
      HttpResponse.json({ items: [{ id: 4, watched_on: '2026-01-02', rewatch: false, rating: null, movie }], next_cursor: null }),
    ),
    http.delete(`${API}/me/diary/4`, async () => {
      deleted++;
      await gate.promise;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  renderApp(<UserPage />, { at: '/u/zed', path: '/u/:username' });
  const button = await screen.findByRole('button', { name: /remove film 1/i });
  await userEvent.click(button);
  expect(button).toHaveAttribute('aria-disabled', 'true');
  await userEvent.click(button);
  await waitFor(() => expect(deleted).toBe(1));
  gate.resolve();
  expect(await screen.findByText(/nothing logged yet/i)).toBeInTheDocument();
  expect(deleted).toBe(1);
});

describe('changing pages', () => {
  function Go() {
    const navigate = useNavigate();
    return (
      <button type="button" onClick={() => navigate('/watchlist')}>
        go
      </button>
    );
  }
  const open = () =>
    renderApp(
      <>
        <Go />
        <AppShell />
      </>,
    );
  const page = () => document.querySelector<HTMLElement>('.shell__page')!;

  it('the first page is there at once; the next one fades in, without a blur', async () => {
    open();
    expect(page().style.opacity).not.toBe('0');
    const first = page();
    act(() => screen.getByRole('button', { name: 'go' }).click());
    await waitFor(() => expect(page()).not.toBe(first));
    expect(page().style.filter).toBe('');
    await waitFor(() => expect(page().style.opacity).toBe('1'));
  });

  it('nothing moves for someone who asked for less motion', async () => {
    localStorage.setItem('reelmind.preferences', JSON.stringify({ reduceMotion: true }));
    open();
    const first = page();
    act(() => screen.getByRole('button', { name: 'go' }).click());
    await waitFor(() => expect(page()).not.toBe(first));
    expect(page().style.opacity).not.toBe('0');
    expect(document.querySelector('.shell__sweep')).toBeNull();
  });
});
