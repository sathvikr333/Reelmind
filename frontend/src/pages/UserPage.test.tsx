import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from '../api/client';
import { movieDto, personDto } from '../test/fixtures';
import { renderApp, signedIn } from '../test/render';
import { API, server } from '../test/server';
import { AnalyticsPage } from './AnalyticsPage';
import { UserPage } from './UserPage';

afterEach(() => endSession());

const noCounts = {
  films_watched: null,
  diary_entries: null,
  ratings: null,
  reviews: null,
  watchlist: null,
  connections: null,
};

function profile(extra: object = {}) {
  return {
    username: 'zed',
    display_name: 'Zed',
    avatar_url: null,
    bio: null,
    joined: null,
    counts: noCounts,
    restricted: false,
    visible: {},
    relationship: null,
    can_connect: false,
    ...extra,
  };
}
const serve = (extra: object) => server.use(http.get(`${API}/users/zed`, () => HttpResponse.json(profile(extra))));
const open = () => renderApp(<UserPage />, { at: '/u/zed', path: '/u/:username' });
const privateAnswer = () => HttpResponse.json({ detail: 'private', code: 'private' }, { status: 403 });

describe('profile', () => {
  it('a restricted one shows only the name and that it is private', async () => {
    serve({ restricted: true });
    open();
    expect(await screen.findByText('This profile is private')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Zed' })).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /statistics/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in to connect' })).toBeInTheDocument();
  });

  it('leaves out closed counts and tabs instead of showing zero', async () => {
    serve({ counts: { ...noCounts, ratings: 4 }, visible: { ratings: false, watchlist: true, watched: false } });
    server.use(http.get(`${API}/users/zed/watchlist`, () => HttpResponse.json([movieDto(3)])));
    open();
    expect(await screen.findByText('4')).toBeInTheDocument();
    expect(screen.getByText('Ratings')).toBeInTheDocument();
    for (const label of ['Films', 'Diary entries', 'Reviews']) {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }
    expect(screen.queryByText('0')).not.toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Watchlist']);
    expect(await screen.findByRole('link', { name: /film 3/i })).toBeInTheDocument();
  });

  it('a section that turns out private says so', async () => {
    serve({ visible: { watchlist: true } });
    server.use(http.get(`${API}/users/zed/watchlist`, privateAnswer));
    open();
    expect(await screen.findByText('@zed keeps their watchlist private.')).toBeInTheDocument();
  });

  it('moves between tabs with the arrow keys, to connections', async () => {
    serve({ visible: { watched: true, connections: true } });
    server.use(
      http.get(`${API}/users/zed/diary`, privateAnswer),
      http.get(`${API}/users/zed/connections`, () =>
        HttpResponse.json({ items: [personDto('amy')], next_cursor: null }),
      ),
    );
    open();
    expect(await screen.findByText('@zed keeps their diary private.')).toBeInTheDocument();
    screen.getByRole('tab', { name: 'Diary' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Connections' })).toHaveFocus();
    expect(await screen.findByRole('link', { name: /amy/i })).toHaveAttribute('href', '/u/amy');
  });

  it('connecting updates the page, and blocking makes it unavailable', async () => {
    signedIn();
    let relationship = 'none';
    let blocked = false;
    server.use(
      http.get(`${API}/users/zed`, () => HttpResponse.json(profile({ relationship, can_connect: true }))),
      http.put(`${API}/me/connections/zed`, () => {
        relationship = 'requested';
        return HttpResponse.json({ relationship });
      }),
      http.put(`${API}/me/blocks/zed`, () => {
        blocked = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Connect with @zed' }));
    expect(await screen.findByRole('button', { name: 'Withdraw request to @zed' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Block' }));
    expect(blocked).toBe(false);
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Block' }));
    expect(await screen.findByText(/you blocked @zed/i)).toBeInTheDocument();
    expect(blocked).toBe(true);
  });
});

const rating = (id: number, stars: number) => ({
  rating: stars,
  rated_at: '2026-03-05T12:00:00Z',
  movie: { id, title: `Film ${id}`, release_year: 2010, poster_path: null, runtime_minutes: 100 },
});

describe('ratings and reviews on a profile', () => {
  it('shows the ratings of the person whose profile it is, page by page', async () => {
    signedIn(); // as ada, looking at zed
    serve({ visible: { ratings: true, reviews: true } });
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.get(`${API}/users/zed/ratings`, ({ request }) =>
        new URL(request.url).searchParams.get('cursor') === 'next'
          ? HttpResponse.json({ items: [rating(8, 4)], next_cursor: null })
          : HttpResponse.json({ items: [rating(7, 9)], next_cursor: 'next' }),
      ),
    );
    open();
    expect(await screen.findByRole('link', { name: /film 7/i })).toHaveAttribute('href', '/movie/7');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Ratings', 'Reviews']);
    expect(screen.getByText('Mar 5, 2026')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('link', { name: /film 8/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /film 7/i })).toBeInTheDocument();
  });

  it('calls them "My ratings" and "My reviews" on your own profile', async () => {
    signedIn(1, 'zed');
    serve({ visible: { ratings: true, reviews: true } });
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.get(`${API}/users/zed/ratings`, () => HttpResponse.json({ items: [], next_cursor: null })),
      http.get(`${API}/users/zed/reviews`, () => HttpResponse.json({ items: [], next_cursor: null })),
    );
    open();
    expect(await screen.findByText(/no ratings yet\. open any film/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'My reviews' }));
    expect(screen.getByRole('tab', { name: 'My reviews' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText(/no reviews yet|nothing reviewed|haven’t/i)).toBeInTheDocument();
  });

  it('keeps the open tab in the address, so Back returns to it', async () => {
    serve({ visible: { ratings: true, reviews: true } });
    server.use(
      http.get(`${API}/users/zed/ratings`, () => HttpResponse.json({ items: [], next_cursor: null })),
      http.get(`${API}/users/zed/reviews`, () => HttpResponse.json({ items: [], next_cursor: null })),
    );
    const Address = () => <output>{useLocation().search}</output>;
    renderApp(<><UserPage /><Address /></>, { at: '/u/zed?tab=reviews', path: '/u/:username' });
    expect(await screen.findByRole('tab', { name: 'Reviews' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(screen.getByRole('tab', { name: 'Ratings' }));
    expect(await screen.findByText('?tab=ratings')).toBeInTheDocument();
  });

  it('private and failed ratings each say so', async () => {
    serve({ visible: { ratings: true } });
    server.use(http.get(`${API}/users/zed/ratings`, privateAnswer));
    const { unmount } = open();
    expect(await screen.findByText('@zed keeps their ratings private.')).toBeInTheDocument();
    unmount();
    server.use(http.get(`${API}/users/zed/ratings`, () => new HttpResponse(null, { status: 500 })));
    open();
    expect(await screen.findByText('Could not load ratings.')).toBeInTheDocument();
  });

  it('a long watchlist comes in pages, and never shows a film twice', async () => {
    serve({ visible: { watchlist: true } });
    const asked: string[] = [];
    server.use(
      http.get(`${API}/users/zed/watchlist`, ({ request }) => {
        const offset = Number(new URL(request.url).searchParams.get('offset'));
        asked.push(String(offset));
        // The second page repeats film 30, as it does when one is added meanwhile.
        const ids = offset === 0 ? Array.from({ length: 31 }, (_, i) => i + 1) : [30, 31, 32];
        return HttpResponse.json(ids.map((id) => movieDto(id)));
      }),
    );
    open();
    await screen.findByRole('link', { name: /film 30\b/i });
    expect(screen.queryByRole('link', { name: /film 31\b/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('link', { name: /film 32\b/i })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /film 30\b/i })).toHaveLength(1);
    expect(asked).toEqual(['0', '30']);
  });
});

describe('your own watchlist on your profile', () => {
  it('drops a film as soon as you remove it', async () => {
    signedIn(1, 'zed');
    serve({ visible: { watchlist: true } });
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([movieDto(1), movieDto(2)])),
      http.delete(`${API}/me/watchlist/1`, () => new HttpResponse(null, { status: 204 })),
    );
    open();
    await screen.findByRole('link', { name: /film 1/i });
    await userEvent.click(screen.getByRole('button', { name: /remove film 1/i }));
    await waitFor(() => expect(screen.queryByRole('link', { name: /film 1/i })).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: /film 2/i })).toBeInTheDocument();
  });
});

describe('statistics', () => {
  it('names hidden sections and draws no zeros for them', async () => {
    server.use(
      http.get(`${API}/users/zed/stats`, () =>
        HttpResponse.json({
          year: null,
          films_watched: 0,
          diary_entries: 0,
          rewatches: 0,
          watch_minutes: 0,
          entries_without_runtime: 0,
          ratings_count: 0,
          average_rating: null,
          rating_distribution: Array(10).fill(0),
          reviews_count: 2,
          top_genres: [],
          per_month: [],
          per_year: [],
          hidden: ['watched', 'ratings'],
        }),
      ),
      http.get(`${API}/users/zed/diary`, privateAnswer),
    );
    renderApp(<AnalyticsPage />, { at: '/u/zed/stats', path: '/u/:username/stats' });
    await waitFor(() =>
      expect(screen.getByText(/not shared with you by @zed: watched films and diary, ratings/i)).toBeInTheDocument(),
    );
    expect(screen.getByText('Reviews written')).toBeInTheDocument();
    for (const label of ['Films watched', 'Average rating', 'Watch activity', 'Recently watched', 'How they rate']) {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }
    expect(screen.queryByText(/nothing logged yet/i)).not.toBeInTheDocument();
  });
});
