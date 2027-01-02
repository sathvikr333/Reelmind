import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from '../api/client';
import { deferred, movieDto, personDto } from '../test/fixtures';
import { groupDto, groupFilmDto } from '../test/groupFixtures';
import { renderApp, signedIn } from '../test/render';
import { API, server } from '../test/server';
import { GroupPage } from './GroupPage';
import { GroupsPage } from './GroupsPage';

afterEach(() => endSession());

const films = (items: object[]) =>
  http.get(`${API}/groups/3/movies`, () => HttpResponse.json({ items, next_cursor: null }));
const group = (extra: object = {}) =>
  http.get(`${API}/groups/3`, () => HttpResponse.json(groupDto(3, extra)));
const movies = () =>
  http.get(`${API}/movies`, () =>
    HttpResponse.json({ items: [movieDto(8, { title: 'Ran' })], total: 1, limit: 60, offset: 0 }),
  );

/** The group page, plus somewhere to land when it sends you back to the list. */
const open = (section = '') =>
  renderApp(
    <Routes>
      <Route path="/groups" element={<p>the groups list</p>} />
      <Route path="/groups/:id/:section?" element={<GroupPage />} />
    </Routes>,
    { at: `/groups/3${section}` },
  );

describe('discover', () => {
  const discover = () => {
    signedIn();
    server.use(
      http.get(`${API}/me/group-invitations`, () => HttpResponse.json([])),
      http.get(`${API}/groups/discover`, ({ request }) => {
        const q = new URL(request.url).searchParams.get('q');
        const item = groupDto(q ? 5 : 4, { my_role: null, visibility: 'public' });
        return HttpResponse.json({ items: q === 'zzz' ? [] : [item], next_cursor: null });
      }),
    );
    renderApp(<GroupsPage tab="discover" />);
  };

  it('searches, announces in one status, and joins', async () => {
    discover();
    server.use(http.post(`${API}/groups/5/join`, () => HttpResponse.json(groupDto(5))));
    const shown = await screen.findByText('1 group shown.');
    const box = screen.getByRole('searchbox');
    await userEvent.type(box, 'zzz');
    await screen.findByText('No public group matches “zzz”.');
    expect(shown).toHaveTextContent('No public group matches'); // the same element
    await userEvent.clear(box);
    await userEvent.type(box, 'five');
    await userEvent.click(await screen.findByRole('button', { name: 'Join Group 5' }));
    expect(await screen.findByRole('link', { name: 'Joined. Open Group 5' })).toHaveFocus();
  });

  it('shows why you can’t come back', async () => {
    discover();
    const why = 'You were removed from this group. An admin can invite you back.';
    server.use(
      http.post(`${API}/groups/4/join`, () => HttpResponse.json({ detail: why, code: 'removed' }, { status: 403 })),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Join Group 4' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(why);
  });
});

describe('group films', () => {
  it('adds a film with a note, then removes it', async () => {
    signedIn();
    const sent: unknown[] = [];
    let removed = false;
    server.use(
      group(),
      films([]),
      movies(),
      http.put(`${API}/groups/3/movies/8`, async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(groupFilmDto(8, { mine: true }));
      }),
      http.delete(`${API}/groups/3/movies/8`, () => {
        removed = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Add a film' }));
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.type(dialog.getByRole('searchbox'), 'ran');
    await userEvent.click(await dialog.findByRole('button', { name: /Ran/ }));
    expect(dialog.getByRole('searchbox')).toHaveFocus();
    await userEvent.type(dialog.getByRole('textbox'), 'Great');
    await userEvent.click(dialog.getByRole('button', { name: 'Recommend it' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Remove: Film 8' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Remove Film 8?' })).getByRole('button', { name: 'Remove film' }));
    await screen.findByText(/Nothing recommended yet/);
    expect(sent).toEqual([{ recommended: true, note: 'Great' }]);
    expect(removed).toBe(true);
  });

  it('recommends from the watchlist without losing focus, then takes it off', async () => {
    signedIn();
    const sent: unknown[] = [];
    server.use(
      group(),
      films([groupFilmDto(5, { recommended: false, on_watchlist: true })]),
      http.put(`${API}/groups/3/movies/5`, async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(groupFilmDto(5, { recommended: true, on_watchlist: sent.length === 1 }));
      }),
    );
    open('/watchlist');
    await userEvent.click(await screen.findByRole('button', { name: 'Recommend: Film 5' }));
    const takeOff = screen.getByRole('button', { name: 'Take off watchlist: Film 5' });
    await waitFor(() => expect(takeOff).toHaveFocus());
    await userEvent.click(takeOff);
    await screen.findByText('The group watchlist is empty.');
    expect(sent).toEqual([{ recommended: true }, { on_watchlist: false }]);
  });

  it('keeps a spoiler hidden until asked for', async () => {
    signedIn();
    server.use(
      group(),
      films([groupFilmDto(5)]),
      http.get(`${API}/groups/3/movies/5/opinions`, () =>
        HttpResponse.json([{ person: personDto('bea'), rating: 9, review: 'He was dead.', has_spoilers: true }]),
      ),
    );
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'What members think of Film 5' }));
    const show = await screen.findByRole('button', { name: 'Show review by bea' });
    expect(screen.queryByText('He was dead.')).not.toBeInTheDocument();
    await userEvent.click(show);
    expect(screen.getByText('He was dead.')).toBeInTheDocument();
  });
});

describe('group activity, leaving, settings', () => {
  it('writes the feed as sentences', async () => {
    signedIn();
    const film = groupFilmDto(5).movie;
    const kinds = ['created', 'joined', 'left', 'recommended', 'watchlisted'];
    server.use(
      group(),
      http.get(`${API}/groups/3/feed`, () =>
        HttpResponse.json({
          items: kinds.map((kind, id) => ({
            id,
            kind,
            actor: personDto('bea'),
            movie: id > 2 ? film : null,
            created_at: '2026-01-01T00:00:00Z',
          })),
          next_cursor: null,
        }),
      ),
    );
    open('/activity');
    const rows = await screen.findAllByRole('listitem');
    expect(rows.map((row) => row.querySelector('p')!.textContent)).toEqual([
      'bea created the group.',
      'bea joined.',
      'bea left.',
      'bea recommended Film 5.',
      'bea added Film 5 to the watchlist.',
    ]);
  });

  it('a member leaves a private group and lands on the list', async () => {
    signedIn();
    let left = false;
    server.use(
      group(),
      films([]),
      http.post(`${API}/groups/3/leave`, () => {
        left = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Leave group' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Leave group' }));
    await screen.findByText('the groups list');
    expect(left).toBe(true);
  });

  it('the owner deletes the group after confirming', async () => {
    signedIn();
    let deleted = false;
    server.use(
      group({ my_role: 'owner' }),
      http.delete(`${API}/groups/3`, () => {
        deleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    open('/settings');
    await userEvent.click(await screen.findByRole('button', { name: 'Delete group' }));
    expect(deleted).toBe(false);
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete for everyone' }));
    await screen.findByText('the groups list');
    expect(deleted).toBe(true);
  });

  it('a save keeps what was typed meanwhile, goes once, and marks a missing name', async () => {
    signedIn();
    const slow = deferred();
    let saves = 0;
    server.use(
      group({ my_role: 'owner' }),
      http.patch(`${API}/groups/3`, async () => {
        saves++;
        await slow.promise;
        return HttpResponse.json(groupDto(3, { my_role: 'owner', name: 'First' }));
      }),
    );
    open('/settings');
    const name = await screen.findByRole('textbox', { name: 'Name' });
    const save = screen.getByRole('button', { name: 'Save changes' });
    await userEvent.clear(name);
    await userEvent.click(save);
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAccessibleDescription(/^Give the group a name\./);
    expect(name).toHaveFocus();
    await userEvent.type(name, 'First');
    await userEvent.dblClick(save);
    await userEvent.type(name, ' and more');
    slow.resolve();
    await screen.findByText('Saved.');
    expect(name).toHaveValue('First and more');
    expect(saves).toBe(1);
  });
});
