/* Taking a deletion back, against a small server that behaves like backend/app/undo.py. */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from './api/client';
import { toMovie } from './api/movies';
import { MovieCard } from './components/MovieCard/MovieCard';
import { Reviews } from './components/Reviews/Reviews';
import { useAuth } from './context/authContext';
import { useWatchlist } from './context/watchlistContext';
import { useFilmActivity } from './hooks/useFilmActivity';
import { UserPage } from './pages/UserPage';
import { deferred, movieDto } from './test/fixtures';
import { renderApp, signedIn } from './test/render';
import { API, server } from './test/server';

afterEach(() => endSession());

const noContent = (undoId?: string) =>
  new HttpResponse(null, { status: 204, headers: undoId ? { 'X-Undo-Id': undoId } : undefined });
const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const pressUndo = async () => userEvent.click(await screen.findByRole('button', { name: 'Undo' }));

/** A watchlist on the server; `log` is every change in the order it arrived. */
function watchlistServer(start: number[]) {
  const state = { ids: start, log: [] as string[] };
  const copies = new Map<string, { id: number; before: number[] }>();
  server.use(
    http.get(`${API}/me/watchlist`, () => (state.log.push('list'), HttpResponse.json(state.ids.map((id) => movieDto(id))))),
    http.put(`${API}/me/watchlist/:id`, ({ params }) => {
      state.log.push(`put ${params.id}`);
      state.ids = [Number(params.id), ...state.ids.filter((id) => id !== Number(params.id))];
      return noContent();
    }),
    http.delete(`${API}/me/watchlist/:id`, ({ params }) => {
      const id = Number(params.id);
      state.log.push(`delete ${id}`);
      if (!state.ids.includes(id)) return noContent();
      const undoId = `u${copies.size + 1}`;
      copies.set(undoId, { id, before: state.ids });
      state.ids = state.ids.filter((other) => other !== id);
      return noContent(undoId);
    }),
    http.post(`${API}/me/undo/:undoId`, ({ params }) => {
      state.log.push(`undo ${params.undoId}`);
      const copy = copies.get(String(params.undoId));
      if (!copy) return gone();
      copies.delete(String(params.undoId));
      state.ids = copy.before.filter((id) => id === copy.id || state.ids.includes(id));
      return noContent();
    }),
  );
  return state;
}
const gone = () => HttpResponse.json({ detail: "It's too late to undo this.", code: 'undo_gone' }, { status: 404 });

function List() {
  const { ids, status, toggle, retry } = useWatchlist();
  const { signOut } = useAuth();
  return (
    <>
      <p data-testid="list">{`${status}:${ids.join(',')}`}</p>
      {[1, 2, 3, 9].map((id) => (
        <button key={id} type="button" onClick={() => toggle(toMovie(movieDto(id)))}>
          toggle {id}
        </button>
      ))}
      <button type="button" onClick={retry}>
        reload
      </button>
      <button type="button" onClick={signOut}>
        out
      </button>
    </>
  );
}
const listIs = (text: string) => waitFor(() => expect(screen.getByTestId('list').textContent).toBe(text));

describe('the watchlist', () => {
  it('a removed film comes back in its old place', async () => {
    signedIn();
    const state = watchlistServer([1, 2, 3]);
    renderApp(<List />, { toasts: true });
    await listIs('ready:1,2,3');
    await press('toggle 2');
    await listIs('ready:1,3');
    expect(await screen.findByText('Film 2 removed from your watchlist.')).toBeInTheDocument();
    await pressUndo();
    await listIs('ready:1,2,3');
    expect(await screen.findByText('Film 2 is back on your watchlist.')).toBeInTheDocument();
    expect(state.log).toEqual(['list', 'delete 2', 'undo u1']);
  });

  it('also a film added on this page, between the others', async () => {
    signedIn();
    watchlistServer([1]);
    renderApp(<List />, { toasts: true });
    await listIs('ready:1');
    await press('toggle 2');
    await press('toggle 3');
    await listIs('ready:3,2,1');
    await press('toggle 2');
    await pressUndo();
    await listIs('ready:3,2,1');
  });

  it('asks the server for the place when the list was loaded again meanwhile', async () => {
    signedIn();
    const state = watchlistServer([1, 2, 3]);
    renderApp(<List />, { toasts: true });
    await listIs('ready:1,2,3');
    await press('toggle 2');
    await screen.findByRole('button', { name: 'Undo' });
    await press('reload');
    await waitFor(() => expect(state.log.filter((x) => x === 'list')).toHaveLength(2));
    await act(() => new Promise((r) => setTimeout(r, 30)));
    await pressUndo();
    await listIs('ready:1,2,3');
    expect(state.log.at(-1)).toBe('list');
  });

  it('offers Undo only once the removal is saved, and not if you added it again meanwhile', async () => {
    signedIn();
    const state = watchlistServer([1, 2]);
    const gate = deferred();
    server.use(
      http.delete(`${API}/me/watchlist/2`, async () => {
        await gate.promise;
        state.ids = [1];
        return noContent('u1');
      }),
    );
    renderApp(<List />, { toasts: true });
    await listIs('ready:1,2');
    await press('toggle 2');
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    await press('toggle 2');
    gate.resolve();
    await waitFor(() => expect(state.log).toContain('put 2'));
    await listIs('ready:2,1');
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('adding it again closes the message', async () => {
    signedIn();
    watchlistServer([1, 2]);
    renderApp(<List />, { toasts: true });
    await listIs('ready:1,2');
    await press('toggle 2');
    await screen.findByRole('button', { name: 'Undo' });
    await press('toggle 2');
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    await listIs('ready:2,1');
  });

  it('an Undo never overtakes a later click', async () => {
    signedIn();
    const state = watchlistServer([1, 2]);
    renderApp(<List />, { toasts: true });
    await listIs('ready:1,2');
    await press('toggle 2');
    await screen.findByRole('button', { name: 'Undo' });
    const gate = deferred();
    server.use(
      http.post(`${API}/me/undo/u1`, async () => {
        await gate.promise;
        state.log.push('undo u1');
        state.ids = [1, 2];
        return noContent();
      }),
    );
    await pressUndo();
    await listIs('ready:1,2');
    await press('toggle 2');
    await listIs('ready:1');
    gate.resolve();
    await waitFor(() => expect(state.log).toEqual(['list', 'delete 2', 'undo u1', 'delete 2']));
    await listIs('ready:1');
  });

  it('too late: says why, offers no second try, and shows the truth', async () => {
    signedIn();
    const state = watchlistServer([1, 2]);
    renderApp(<List />, { toasts: true });
    await listIs('ready:1,2');
    await press('toggle 2');
    await screen.findByRole('button', { name: 'Undo' });
    server.use(http.post(`${API}/me/undo/:id`, gone));
    await pressUndo();
    expect(await screen.findByText("It's too late to undo this.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    await listIs('ready:1');
    await waitFor(() => expect(state.log.filter((x) => x === 'list')).toHaveLength(2));
  });

  it('a failed Undo can be tried again', async () => {
    signedIn();
    const state = watchlistServer([1, 2]);
    renderApp(<List />, { toasts: true });
    await listIs('ready:1,2');
    await press('toggle 1');
    await screen.findByRole('button', { name: 'Undo' });
    server.use(http.post(`${API}/me/undo/:id`, () => HttpResponse.error(), { once: true }));
    await pressUndo();
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await listIs('ready:1,2');
    expect(state.ids).toEqual([1, 2]);
  });

  it('signing out takes the message along', async () => {
    signedIn();
    watchlistServer([1, 2]);
    server.use(http.post(`${API}/auth/logout`, () => noContent()));
    renderApp(<List />, { toasts: true });
    await listIs('ready:1,2');
    await press('toggle 1');
    await screen.findByRole('button', { name: 'Undo' });
    await press('out');
    expect(screen.queryByText(/removed from your watchlist/)).not.toBeInTheDocument();
  });

  it('a guest’s film goes back between the ones it stood between', async () => {
    localStorage.setItem('reelmind.watchlist', '[1,2,3]');
    renderApp(<List />, { toasts: true });
    await press('toggle 2');
    await screen.findByRole('button', { name: 'Undo' });
    await press('toggle 9');
    await listIs('ready:9,1,3');
    await pressUndo();
    await listIs('ready:9,1,2,3');
    expect(localStorage.getItem('reelmind.watchlist')).toBe('[9,1,2,3]');
  });
});

describe('marking a film as watched', () => {
  const movie = { id: 2, title: 'Film 2', release_year: 2010, poster_path: null, runtime_minutes: 100 };
  function open() {
    signedIn();
    const state = watchlistServer([1, 2, 3]);
    const diary = new Set<number>();
    server.use(
      http.post(`${API}/me/diary`, () => {
        diary.add(40);
        return HttpResponse.json({ id: 40, watched_on: '2026-01-02', rewatch: false, rating: null, movie });
      }),
      http.delete(`${API}/me/diary/40`, () => (diary.delete(40), noContent('d1'))),
    );
    renderApp(<><List /><MovieCard movie={toMovie(movieDto(2))} /></>, { toasts: true });
    return { state, diary };
  }
  const mark = async () => userEvent.click(await screen.findByRole('button', { name: 'Mark Film 2 as watched today' }));

  it('Undo reverses both the diary entry and the removal', async () => {
    const { diary } = open();
    await mark();
    expect(await screen.findByText('Film 2 logged as watched today.')).toBeInTheDocument();
    await listIs('ready:1,3');
    expect(diary.size).toBe(1);
    await pressUndo();
    expect(await screen.findByText(/^Undone\./)).toBeInTheDocument();
    await listIs('ready:1,2,3');
    expect(diary.size).toBe(0);
  });

  it('says which half failed, and tries only that one again', async () => {
    const { state, diary } = open();
    await mark();
    await screen.findByRole('button', { name: 'Undo' });
    server.use(http.delete(`${API}/me/diary/40`, () => new HttpResponse(null, { status: 500 }), { once: true }));
    await pressUndo();
    expect(await screen.findByText('Film 2 is still in your diary; that part could not be undone.')).toBeInTheDocument();
    await listIs('ready:1,2,3');
    await press('Try again');
    expect(await screen.findByText(/^Undone\./)).toBeInTheDocument();
    expect(diary.size).toBe(0);
    expect(state.log.filter((x) => x.startsWith('undo'))).toHaveLength(1);
  });

  it('is honest when the film can’t go back on the watchlist any more', async () => {
    const { diary } = open();
    await mark();
    await screen.findByRole('button', { name: 'Undo' });
    server.use(http.post(`${API}/me/undo/:id`, gone));
    await pressUndo();
    expect(
      await screen.findByText('Film 2 is out of your diary, but could not be put back on your watchlist.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(diary.size).toBe(0);
  });
});

describe('a review', () => {
  const mine = {
    id: 7, movie_id: 1, body: 'It stayed with me.', username: 'ada', author_rating: null, has_spoilers: false,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  };
  function Film() {
    const [film] = useState(() => toMovie(movieDto(1, { review_count: 4 })));
    const activity = useFilmActivity(film);
    return (
      <>
        <p data-testid="count">{activity.stats.reviewCount}</p>
        <Reviews movieId={1} movieTitle="Film 1" activity={activity} />
      </>
    );
  }
  function open() {
    signedIn();
    const state = { review: mine as object | null };
    const film = () => movieDto(1, { review_count: state.review ? 4 : 3 });
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.get(`${API}/movies/1`, () => HttpResponse.json(film())),
      http.get(`${API}/movies/1/me`, () =>
        HttpResponse.json({ rating: null, reaction: null, review: state.review, times_watched: 0, last_watched_on: null }),
      ),
      http.get(`${API}/movies/1/reviews`, () => HttpResponse.json({ items: [mine], next_cursor: null, total: 1 })),
      http.delete(`${API}/reviews/7`, () => ((state.review = null), noContent('r1'))),
      http.post(`${API}/me/undo/r1`, () => ((state.review = mine), noContent())),
    );
    renderApp(<Film />, { toasts: true });
    return state;
  }
  const remove = async () => userEvent.click(await screen.findByRole('button', { name: 'Delete my review' }));
  const inList = () => screen.queryAllByRole('listitem').filter((li) => within(li).queryByText('It stayed with me.'));

  it('is deleted without a question, and Undo brings back list, count and form', async () => {
    open();
    await remove();
    expect(await screen.findByText('Review deleted.')).toBeInTheDocument();
    expect(screen.getByTestId('count')).toHaveTextContent('3');
    expect(screen.getByLabelText(/write a review/i)).toHaveValue('');
    await waitFor(() => expect(inList()).toHaveLength(0));
    await pressUndo();
    expect(await screen.findByText('Your review is back.')).toBeInTheDocument();
    await waitFor(() => expect(inList()).toHaveLength(1));
    expect(screen.getByTestId('count')).toHaveTextContent('4');
    expect(screen.getByLabelText(/your review/i, { selector: 'textarea' })).toHaveValue('It stayed with me.');
  });

  it('keeps a new text you had begun', async () => {
    open();
    await remove();
    await screen.findByText('Review deleted.');
    await userEvent.type(screen.getByLabelText(/write a review/i), 'Second thoughts');
    await pressUndo();
    await screen.findByText('Your review is back.');
    await screen.findByRole('button', { name: 'Save changes' });
    expect(screen.getByLabelText(/your review/i, { selector: 'textarea' })).toHaveValue('Second thoughts');
  });

  it('a newer one, from another tab, is not overwritten but shown', async () => {
    const state = open();
    await remove();
    await screen.findByText('Review deleted.');
    const detail = 'There is a newer one already, so nothing was changed.';
    server.use(
      http.post(`${API}/me/undo/r1`, () => {
        state.review = { ...mine, id: 8, body: 'Newer words.' };
        return HttpResponse.json({ detail, code: 'undo_newer' }, { status: 409 });
      }),
    );
    await pressUndo();
    expect(await screen.findByText(detail)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(await screen.findByDisplayValue('Newer words.')).toBeInTheDocument();
  });

  it('with no connection the form and its text stay, and a second try works', async () => {
    open();
    await remove();
    await screen.findByText('Review deleted.');
    const text = screen.getByLabelText(/write a review/i);
    await userEvent.type(text, 'Draft');
    server.use(http.post(`${API}/me/undo/r1`, () => HttpResponse.error(), { once: true }));
    await pressUndo();
    const again = await screen.findByRole('button', { name: 'Try again' });
    expect(text).toHaveValue('Draft');
    await userEvent.click(again);
    expect(await screen.findByText('Your review is back.')).toBeInTheDocument();
  });

  it('a lost answer: "gone" on the second try is not called a failure', async () => {
    const state = open();
    await remove();
    await screen.findByText('Review deleted.');
    let tries = 0;
    server.use(
      http.post(`${API}/me/undo/r1`, () => {
        state.review = mine;
        return ++tries === 1 ? HttpResponse.error() : gone();
      }),
    );
    await pressUndo();
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/may have worked after all/)).toBeInTheDocument();
    await waitFor(() => expect(inList()).toHaveLength(1));
  });

  it('a failed deletion says so and changes nothing', async () => {
    open();
    server.use(http.delete(`${API}/reviews/7`, () => new HttpResponse(null, { status: 500 })));
    await remove();
    expect(await screen.findByText('Could not delete your review. Please try again.')).toBeInTheDocument();
    expect(screen.getByTestId('count')).toHaveTextContent('4');
    expect(screen.getByDisplayValue('It stayed with me.')).toBeInTheDocument();
  });
});

describe('the diary', () => {
  const entry = (id: number, day: string) => ({
    id, watched_on: day, rewatch: false, rating: null,
    movie: { id, title: `Film ${id}`, release_year: 2010, poster_path: null, runtime_minutes: 100 },
  });
  function open() {
    signedIn(1, 'zed');
    const all = [entry(3, '2026-03-03'), entry(2, '2026-03-02'), entry(1, '2026-03-01')];
    const state = { entries: all, loads: 0 };
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.get(`${API}/users/zed`, () => {
        const n = state.entries.length;
        const counts = { films_watched: n, diary_entries: n, ratings: null, reviews: null, watchlist: null };
        const visible = { watched: true, connections: true };
        return HttpResponse.json({ username: 'zed', display_name: null, bio: null, joined: null, counts, visible });
      }),
      http.get(`${API}/users/zed/connections`, () => HttpResponse.json({ items: [], next_cursor: null })),
      http.get(`${API}/users/zed/diary`, () => (state.loads++, HttpResponse.json({ items: state.entries, next_cursor: null }))),
      http.delete(`${API}/me/diary/2`, () => ((state.entries = all.filter((e) => e.id !== 2)), noContent('d2'))),
      http.post(`${API}/me/undo/d2`, () => ((state.entries = all), noContent())),
    );
    renderApp(<UserPage />, { at: '/u/zed', path: '/u/:username', toasts: true });
    return state;
  }
  const titles = () => screen.queryAllByRole('listitem').map((li) => /Film \d/.exec(li.textContent)?.[0]);
  const count = (label: string) => screen.getByText(label).nextElementSibling;

  it('an entry comes back in its place, and the counts follow', async () => {
    const state = open();
    await userEvent.click(await screen.findByRole('button', { name: /^Remove Film 2/ }));
    expect(await screen.findByText('Film 2 removed from your diary.')).toBeInTheDocument();
    await waitFor(() => expect(titles()).toEqual(['Film 3', 'Film 1']));
    await waitFor(() => expect(count('Diary entries')).toHaveTextContent('2'));
    expect(count('Films')).toHaveTextContent('2');
    await pressUndo();
    await waitFor(() => expect(titles()).toEqual(['Film 3', 'Film 2', 'Film 1']));
    await waitFor(() => expect(count('Diary entries')).toHaveTextContent('3'));
    expect(state.loads).toBe(1);
  });

  it('also when you looked at another tab in between', async () => {
    open();
    await userEvent.click(await screen.findByRole('button', { name: /^Remove Film 2/ }));
    await screen.findByText('Film 2 removed from your diary.');
    await userEvent.click(screen.getByRole('tab', { name: 'Connections' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Diary' }));
    await waitFor(() => expect(titles()).toEqual(['Film 3', 'Film 1']));
    await pressUndo();
    await waitFor(() => expect(titles()).toEqual(['Film 3', 'Film 2', 'Film 1']));
  });
});
