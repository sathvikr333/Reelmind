/* Screens: errors, links, focus, keyboard and the small confirmed bugs. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { endSession, REQUEST_TIMEOUT_MS } from './api/client';
import { toMovie } from './api/movies';
import { AuthModal } from './components/Auth/AuthModal';
import { Avatar } from './components/Avatar/Avatar';
import { ErrorBoundary } from './components/ErrorBoundary/ErrorBoundary';
import { Hero } from './components/Hero/Hero';
import { Modal } from './components/Modal/Modal';
import { MovieCard } from './components/MovieCard/MovieCard';
import { StarRating } from './components/StarRating/StarRating';
import { useAuth } from './context/authContext';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { HomePage } from './pages/HomePage';
import { MovieDetailsPage } from './pages/MovieDetailsPage';
import { UserPage } from './pages/UserPage';
import tokens from './styles/tokens.css?raw';
import { movieDto } from './test/fixtures';
import { renderApp, signedIn } from './test/render';
import { API, server } from './test/server';

afterEach(() => {
  endSession();
  vi.useRealTimers();
});

const fail = () => new HttpResponse(null, { status: 500 });
const missing = () => new HttpResponse(null, { status: 404 });

function filmServer(extra = {}) {
  server.use(
    http.get(`${API}/movies/1`, () => HttpResponse.json(movieDto(1, extra))),
    http.get(`${API}/movies/1/similar`, () => HttpResponse.json([])),
    http.get(`${API}/movies/1/ratings`, () => HttpResponse.json({ counts: Array(10).fill(0) })),
    http.get(`${API}/movies/1/reviews`, () => HttpResponse.json({ items: [], next_cursor: null, total: 0 })),
  );
}
const openFilm = () => renderApp(<MovieDetailsPage />, { at: '/movie/1', path: '/movie/:id' });
const review = (username: string, body = 'Loved it') => ({
  id: 7,
  movie_id: 1,
  body,
  created_at: '2026-01-01T10:00:00Z',
  updated_at: '2026-01-01T10:00:00Z',
  username,
  author_rating: null,
});

describe('errors and 404s', () => {
  it('film page: a failure offers "Try again", which works', async () => {
    filmServer();
    server.use(http.get(`${API}/movies/1`, fail));
    openFilm();
    const again = await screen.findByRole('button', { name: /try again/i });
    expect(screen.queryByText(/no such film/i)).not.toBeInTheDocument();
    server.use(http.get(`${API}/movies/1`, () => HttpResponse.json(movieDto(1))));
    await userEvent.click(again);
    expect(await screen.findByRole('heading', { level: 1, name: 'Film 1' })).toBeInTheDocument();
    expect(document.title).toBe('Film 1 · ReelMind');
  });

  it('film page: 404 says there is no such film', async () => {
    filmServer();
    server.use(http.get(`${API}/movies/1`, missing));
    openFilm();
    expect(await screen.findByText(/no such film/i)).toBeInTheDocument();
  });

  it('profile: 404 and failure are different', async () => {
    server.use(http.get(`${API}/users/zed`, fail));
    renderApp(<UserPage />, { at: '/u/zed', path: '/u/:username' });
    expect(await screen.findByRole('button', { name: /try again/i })).toBeInTheDocument();
  });

  it('statistics: failure is not reported as a missing member', async () => {
    server.use(http.get(`${API}/users/zed/stats`, fail), http.get(`${API}/users/zed/diary`, fail));
    renderApp(<AnalyticsPage />, { at: '/u/zed/stats', path: '/u/:username/stats' });
    expect(await screen.findAllByRole('button', { name: /try again/i })).not.toHaveLength(0);
    expect(screen.queryByText(/no such member/i)).not.toBeInTheDocument();
  });

  it('statistics: 404 is a missing member', async () => {
    server.use(http.get(`${API}/users/zed/stats`, missing), http.get(`${API}/users/zed/diary`, missing));
    renderApp(<AnalyticsPage />, { at: '/u/zed/stats', path: '/u/:username/stats' });
    expect(await screen.findByText(/no such member/i)).toBeInTheDocument();
  });

  it('home: hero and rows offer a retry, and say when the server is waking', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    server.use(http.get(`${API}/movies`, () => new Promise<never>(() => {})));
    renderApp(<HomePage />);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getAllByText(/waking the server/i).length).toBeGreaterThan(0);
    await act(() => vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS));
    expect(screen.getAllByRole('button', { name: /try again/i })).toHaveLength(6);
  });

  it('a crash shows a fallback instead of a blank page, and recovers on a new key', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    function Broken(): never {
      throw new Error('boom');
    }
    const view = render(
      <ErrorBoundary key="a">
        <Broken />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/something went wrong/i);
    view.rerender(
      <ErrorBoundary key="b">
        <p>fine</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText('fine')).toBeInTheDocument();
  });
});

describe('film page', () => {
  it('links a reviewer’s name and avatar to their profile', async () => {
    filmServer();
    server.use(
      http.get(`${API}/movies/1/reviews`, () => HttpResponse.json({ items: [review('zed')], next_cursor: null, total: 1 })),
    );
    openFilm();
    expect(await screen.findByRole('link', { name: 'zed' })).toHaveAttribute('href', '/u/zed');
    expect(screen.getByText('ZE').closest('a')).toHaveAttribute('href', '/u/zed');
  });

  it('keeps showing "Saved" after the first post', async () => {
    signedIn();
    filmServer();
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.get(`${API}/movies/1/me`, () =>
        HttpResponse.json({ rating: null, reaction: null, review: null, times_watched: 0, last_watched_on: null }),
      ),
      http.post(`${API}/movies/1/reviews`, () => HttpResponse.json(review('ada', 'Nice'))),
    );
    openFilm();
    await userEvent.type(await screen.findByLabelText(/write a review/i), 'Nice');
    await userEvent.click(screen.getByRole('button', { name: 'Post review' }));
    await screen.findByRole('button', { name: 'Save changes' });
    expect(screen.getByText('Saved')).toBeInTheDocument();
  });

  it('formats release dates in UTC, and uses a w1280 backdrop with a srcSet', async () => {
    const spy = vi.spyOn(Intl, 'DateTimeFormat');
    vi.resetModules();
    await import('./pages/MovieDetailsPage');
    expect(spy).toHaveBeenCalledWith('en', expect.objectContaining({ month: 'long', timeZone: 'UTC' }));
    spy.mockRestore();

    filmServer({ backdrop_path: '/b.jpg' });
    const { container } = openFilm();
    await screen.findByRole('heading', { level: 1 });
    const img = container.querySelector('.details__backdrop img');
    expect(img).toHaveAttribute('src', expect.stringContaining('/w1280/b.jpg'));
    expect(img?.getAttribute('srcset')).toContain('/w780/b.jpg 780w');
  });
});

describe('dialogs and keyboard', () => {
  function Opener() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          open
        </button>
        <Modal open={open} onClose={() => setOpen(false)} label="Box">
          <button type="button">inside</button>
        </Modal>
      </>
    );
  }

  it('traps Tab in the dialog and gives focus back to the opener', async () => {
    render(<Opener />);
    const opener = screen.getByRole('button', { name: 'open' });
    await userEvent.click(opener);
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'inside' })).toHaveFocus();
    await userEvent.tab();
    expect(close).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'inside' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(opener).toHaveFocus();
  });

  it('focuses the first field of the log-in form and returns focus afterwards', async () => {
    function Ask() {
      const { openAuth } = useAuth();
      return (
        <button type="button" onClick={() => openAuth('login')}>
          sign in
        </button>
      );
    }
    renderApp(<Ask />);
    const opener = screen.getByRole('button', { name: 'sign in' });
    await userEvent.click(opener);
    expect(await screen.findByLabelText('Email')).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(opener).toHaveFocus();
    expect(AuthModal).toBeDefined();
  });

  it('arrow keys move focus along the stars', async () => {
    function Stars() {
      const [value, setValue] = useState(3);
      return <StarRating value={value} onChange={setValue} />;
    }
    render(<Stars />);
    screen.getByRole('radio', { name: '3 out of 10' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: '4 out of 10' })).toHaveFocus();
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(screen.getByRole('radio', { name: '2 out of 10' })).toHaveFocus();
  });

  it('the carousel pauses on keyboard focus and has a pause button', async () => {
    const films = [1, 2].map((id) => toMovie(movieDto(id, { backdrop_path: '/b.jpg', trailer_key: 'k' })));
    const { container } = renderApp(<Hero movies={films} />);
    const progress = () => container.querySelector('.hero__progress');
    expect(progress()).not.toHaveClass('is-paused');
    act(() => screen.getByRole('link', { name: /details/i }).focus());
    expect(progress()).toHaveClass('is-paused');
    act(() => screen.getByRole('link', { name: /details/i }).blur());
    await userEvent.click(screen.getByRole('button', { name: 'Pause slideshow' }));
    expect(progress()).toHaveClass('is-paused');
    await userEvent.click(screen.getByRole('button', { name: 'Play slideshow' }));
    expect(screen.getByRole('button', { name: 'Pause slideshow' })).toBeInTheDocument();
  });
});

describe('small things', () => {
  it('faint text reaches 4.5:1 on every surface', () => {
    const colour = (name: string) => tokens.match(new RegExp(`${name}: (#[0-9a-f]{6})`))![1];
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const surface of ['--c-black', '--c-charcoal', '--c-surface-1', '--c-surface-2', '--c-surface-3']) {
      const ratio = (luminance(colour('--c-text-faint')) + 0.05) / (luminance(colour(surface)) + 0.05);
      expect(ratio, surface).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('a card loads its aura image only on hover or focus', async () => {
    const { container } = renderApp(<MovieCard movie={toMovie(movieDto(1, { poster_path: '/p.jpg' }))} />);
    const aura = container.querySelector<HTMLElement>('.card__aura')!;
    expect(aura.style.backgroundImage).toBe('');
    act(() => screen.getByRole('link').focus());
    await waitFor(() => expect(aura.style.backgroundImage).toContain('/p.jpg'));
  });

  it('avatar falls back to initials when there is no image or it fails', () => {
    const view = render(
      <MemoryRouter>
        <Avatar name="ada" size={32} />
      </MemoryRouter>,
    );
    expect(view.container).toHaveTextContent('AD');
    view.rerender(<Avatar name="ada" size={32} src="/a.png" />);
    const img = view.container.querySelector('img')!;
    expect(img).toHaveAttribute('src', '/a.png');
    fireEvent.error(img);
    expect(view.container.querySelector('img')).toBeNull();
    expect(view.container).toHaveTextContent('AD');
  });
});
