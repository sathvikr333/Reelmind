import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from '../api/client';
import { deferred, personDto } from '../test/fixtures';
import { groupDto, groupFilmDto } from '../test/groupFixtures';
import { renderApp, signedIn } from '../test/render';
import { API, server } from '../test/server';
import { GroupPage } from './GroupPage';

const member = (username: string, role: string) => ({
  person: personDto(username),
  role,
  joined_at: '2026-01-01T00:00:00Z',
});

function group(extra: object = {}) {
  server.use(
    http.get(`${API}/groups/3`, () => HttpResponse.json(groupDto(3, extra))),
    http.get(`${API}/groups/3/members`, () =>
      HttpResponse.json([member('olga', 'owner'), member('adam', 'admin'), member('ada', 'member')]),
    ),
  );
}

const open = (section = '') => renderApp(<GroupPage />, { at: `/groups/3${section}`, path: '/groups/:id/:section?', toasts: true });

afterEach(() => endSession());

describe('group page', () => {
  it('a plain member gets no management tools', async () => {
    signedIn();
    group();
    open('/members');
    await screen.findByText('olga', { selector: 'strong' });
    expect(screen.queryByRole('button', { name: /Remove|Make |Invite/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();
    expect(screen.queryByText('Invite your connections')).not.toBeInTheDocument();
  });

  it('an admin may remove members only, and invite connections', async () => {
    signedIn(1, 'adam');
    group({ my_role: 'admin' });
    server.use(
      http.get(`${API}/groups/3/invitations`, () => HttpResponse.json([])),
      http.get(`${API}/users/adam/connections`, () =>
        HttpResponse.json({ items: [personDto('zed'), personDto('ada')], next_cursor: null }),
      ),
      http.post(`${API}/groups/3/invitations`, () =>
        HttpResponse.json({ detail: 'They don’t accept group invitations.', code: 'cannot_invite' }, { status: 403 }),
      ),
    );
    open('/members');
    expect(await screen.findByRole('button', { name: 'Remove: ada' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove: olga' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Make / })).not.toBeInTheDocument();
    // Someone already in the group isn't offered again.
    expect(screen.queryByRole('button', { name: 'Invite: ada' })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Invite: zed' }));
    expect(await screen.findByText('They don’t accept group invitations.')).toBeInTheDocument();
  });

  it('the owner is told why they can’t just leave, without trying', async () => {
    signedIn(1, 'olga');
    group({ my_role: 'owner' });
    server.use(http.get(`${API}/groups/3/movies`, () => HttpResponse.json({ items: [], next_cursor: null })));
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Leave group' }));
    expect(screen.getByText(/you can’t just leave/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Choose a new owner' })).toHaveAttribute('href', '/groups/3/members');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('an outsider sees the card and Join, and no member content is requested', async () => {
    signedIn();
    server.use(http.get(`${API}/groups/3`, () => HttpResponse.json(groupDto(3, { my_role: null, visibility: 'public' }))));
    open(); // an unexpected request would fail the test (onUnhandledRequest)
    expect(await screen.findByRole('button', { name: 'Join group' })).toBeInTheDocument();
    expect(screen.getByText('Films, activity and members are visible to members only.')).toBeInTheDocument();
  });

  it('404 says it may be private', async () => {
    signedIn();
    server.use(http.get(`${API}/groups/3`, () => HttpResponse.json({ detail: 'Group not found' }, { status: 404 })));
    open();
    expect(await screen.findByText('No such group, or it’s private')).toBeInTheDocument();
  });

  it('a vote shows at once, the last click wins, and a failure rolls back', async () => {
    signedIn();
    group();
    const first = deferred();
    const sent: string[] = [];
    server.use(
      http.get(`${API}/groups/3/movies`, () => HttpResponse.json({ items: [groupFilmDto(5)], next_cursor: null })),
      http.put(`${API}/groups/3/movies/5/vote`, async ({ request }) => {
        const { value } = (await request.json()) as { value: string };
        sent.push(value);
        if (sent.length === 1) {
          await first.promise;
          return HttpResponse.json(groupFilmDto(5, { likes: 3, my_vote: 'like' }));
        }
        return new HttpResponse(null, { status: 500 });
      }),
    );
    open();
    const like = await screen.findByRole('button', { name: /^Like Film 5/ });
    const dislike = screen.getByRole('button', { name: /^Dislike Film 5/ });
    await userEvent.click(like);
    expect(like).toHaveAttribute('aria-pressed', 'true');
    expect(like).toHaveAccessibleName('Like Film 5, 3');
    await userEvent.click(dislike);
    expect(dislike).toHaveAttribute('aria-pressed', 'true');
    expect(like).toHaveAccessibleName('Like Film 5, 2');

    first.resolve();
    expect(await screen.findByText('Your vote could not be saved. Please try again.')).toBeInTheDocument();
    expect(sent).toEqual(['like', 'dislike']);
    // Back to what the server last confirmed: the like.
    expect(like).toHaveAttribute('aria-pressed', 'true');
    expect(dislike).toHaveAttribute('aria-pressed', 'false');
    expect(like).toHaveAccessibleName('Like Film 5, 3');
  });

  it('a failed film load is not an empty list; removing is offered to the adder only', async () => {
    signedIn();
    group();
    let fail = true;
    server.use(
      http.get(`${API}/groups/3/movies`, () =>
        fail
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json({ items: [groupFilmDto(5), groupFilmDto(6, { mine: true })], next_cursor: null }),
      ),
    );
    open();
    expect(await screen.findByText('Could not load the films.')).toBeInTheDocument();
    expect(screen.queryByText(/Nothing recommended yet/)).not.toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Remove: Film 6' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove: Film 5' })).not.toBeInTheDocument();
  });

  it('an admin changing settings sends only what changed, never the visibility', async () => {
    signedIn(1, 'adam');
    group({ my_role: 'admin' });
    const sent: unknown[] = [];
    server.use(
      http.patch(`${API}/groups/3`, async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(groupDto(3, { my_role: 'admin', name: 'New name' }));
      }),
    );
    open('/settings');
    const name = await screen.findByLabelText('Name');
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete group' })).not.toBeInTheDocument();
    await userEvent.clear(name);
    await userEvent.type(name, 'New name');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Saved.');
    expect(sent).toEqual([{ name: 'New name' }]);
  });

  it('transferring ownership is confirmed, and the old owner loses owner tools', async () => {
    signedIn(1, 'olga');
    group({ my_role: 'owner' });
    server.use(
      http.get(`${API}/groups/3/invitations`, () => HttpResponse.json([])),
      http.get(`${API}/users/olga/connections`, () => HttpResponse.json({ items: [], next_cursor: null })),
      http.post(`${API}/groups/3/transfer`, () => HttpResponse.json(groupDto(3, { my_role: 'admin' }))),
    );
    open('/members');
    await userEvent.click(await screen.findByRole('button', { name: 'Make owner: adam' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Transfer ownership' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Make / })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Remove: ada' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove: adam' })).not.toBeInTheDocument();
  });
});
