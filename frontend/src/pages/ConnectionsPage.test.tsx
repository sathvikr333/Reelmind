import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from '../api/client';
import { deferred, personDto } from '../test/fixtures';
import { renderApp, signedIn } from '../test/render';
import { API, server } from '../test/server';
import { ConnectionsPage } from './ConnectionsPage';

const request = (username: string) => ({ person: personDto(username), requested_at: '2026-01-01T00:00:00Z' });

function lists(incoming: string[] = [], outgoing: string[] = [], connected: string[] = []) {
  server.use(
    http.get(`${API}/me/connections/requests`, () =>
      HttpResponse.json({ incoming: incoming.map(request), outgoing: outgoing.map(request) }),
    ),
    http.get(`${API}/users/ada/connections`, () =>
      HttpResponse.json({ items: connected.map((u) => personDto(u)), next_cursor: null }),
    ),
  );
}

const panel = (name: string) => screen.getByRole('region', { name });

afterEach(() => endSession());

describe('connections', () => {
  it('a late answer to an older search is ignored', async () => {
    signedIn();
    lists();
    const slow = deferred();
    const asked: string[] = [];
    server.use(
      http.get(`${API}/users`, async ({ request: r }) => {
        const q = new URL(r.url).searchParams.get('q')!;
        asked.push(q);
        if (q === 'bo') await slow.promise;
        return HttpResponse.json([{ ...personDto(`${q}-match`), relationship: 'none' }]);
      }),
    );
    renderApp(<ConnectionsPage />);
    const box = await screen.findByRole('searchbox');
    await userEvent.type(box, 'b');
    expect(screen.getByText('Type at least 2 characters.')).toBeInTheDocument();
    await userEvent.type(box, 'o');
    await waitFor(() => expect(asked).toEqual(['bo']));
    await userEvent.type(box, 'b');
    await screen.findByText('bob-match');
    slow.resolve();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('bo-match')).not.toBeInTheDocument();
    expect(screen.getByText('1 member found.')).toBeInTheDocument();
  });

  it('accept, decline and withdraw move people between the lists', async () => {
    signedIn();
    lists(['bea', 'cal'], ['dee']);
    server.use(
      http.post(`${API}/me/connections/bea/accept`, () => HttpResponse.json({ relationship: 'connected' })),
      http.delete(`${API}/me/connections/:name`, () => HttpResponse.json({ relationship: 'none' })),
    );
    renderApp(<ConnectionsPage />);
    await screen.findByText('cal');
    const rowOf = (name: string) => within(screen.getByText(name, { selector: 'strong' }).closest('li')!);

    await userEvent.click(rowOf('bea').getByRole('button', { name: 'Accept request from bea' }));
    expect(await within(panel('My connections')).findByText('bea')).toBeInTheDocument();
    expect(within(panel('Requests for you')).queryByText('bea')).not.toBeInTheDocument();
    // The pressed row is gone: focus went to its list's heading, not nowhere.
    expect(within(panel('Requests for you')).getByRole('heading')).toHaveFocus();

    await userEvent.click(rowOf('cal').getByRole('button', { name: 'Decline request from cal' }));
    await within(panel('Requests for you')).findByText('No requests waiting.');

    await userEvent.click(rowOf('dee').getByRole('button', { name: 'Withdraw request to dee' }));
    await within(panel('Requests you sent')).findByText('You have no requests waiting for an answer.');
  });

  it('a failed load is not an empty list', async () => {
    signedIn();
    lists();
    server.use(http.get(`${API}/me/connections/requests`, () => new HttpResponse(null, { status: 500 })));
    renderApp(<ConnectionsPage />);
    expect(await screen.findByText('Could not load your requests.')).toBeInTheDocument();
    expect(screen.queryByText('No requests waiting.')).not.toBeInTheDocument();
  });

  it('asks a guest to sign in', () => {
    renderApp(<ConnectionsPage />);
    expect(screen.getByRole('button', { name: 'Log in' })).toBeInTheDocument();
  });
});
