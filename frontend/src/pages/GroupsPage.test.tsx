import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from '../api/client';
import { personDto } from '../test/fixtures';
import { groupDto } from '../test/groupFixtures';
import { renderApp, signedIn } from '../test/render';
import { API, server } from '../test/server';
import { GroupsPage } from './GroupsPage';

const invitation = (id: number) => ({
  group: groupDto(id, { my_role: null, invited: true }),
  invited_by: personDto('bea'),
  created_at: '2026-01-01T00:00:00Z',
});

afterEach(() => endSession());

describe('groups page', () => {
  it('accepting and declining remove invitations and the count', async () => {
    signedIn();
    const calls: string[] = [];
    server.use(
      http.get(`${API}/me/group-invitations`, () => HttpResponse.json([invitation(3), invitation(4)])),
      http.post(`${API}/groups/3/join`, () => {
        calls.push('join 3');
        return HttpResponse.json(groupDto(3));
      }),
      http.delete(`${API}/me/group-invitations/4`, () => {
        calls.push('decline 4');
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderApp(<GroupsPage tab="invitations" />, { toasts: true });
    await userEvent.click(await screen.findByRole('button', { name: 'Accept invitation to Group 3' }));
    await screen.findByText('You joined Group 3.');
    await userEvent.click(screen.getByRole('button', { name: 'Decline invitation to Group 4' }));
    await screen.findByText('No invitations waiting.');
    expect(calls).toEqual(['join 3', 'decline 4']);
    expect(screen.getByRole('link', { name: 'Invitations' })).toHaveAttribute('aria-current', 'page');
  });

  it('creating a group sends the fields and goes to it', async () => {
    signedIn();
    const sent: unknown[] = [];
    server.use(
      http.get(`${API}/me/group-invitations`, () => HttpResponse.json([])),
      http.get(`${API}/groups`, () => HttpResponse.json([])),
      http.post(`${API}/groups`, async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(groupDto(9), { status: 201 });
      }),
    );
    renderApp(<GroupsPage tab="mine" />, { at: '/groups' });
    await userEvent.click(await screen.findByRole('button', { name: 'Create group' }));
    await userEvent.type(screen.getByLabelText('Name'), ' Owls ');
    await userEvent.click(screen.getByRole('radio', { name: /Public/ }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Create group' }));
    await waitFor(() =>
      expect(sent).toEqual([{ name: 'Owls', description: '', visibility: 'public', cover_movie_id: null }]),
    );
  });
});
