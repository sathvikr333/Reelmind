import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from '../../api/client';
import { groupDto, groupFilmDto } from '../../test/groupFixtures';
import { renderApp, signedIn } from '../../test/render';
import { API, server } from '../../test/server';
import { ShareWithGroup } from './ShareWithGroup';

afterEach(() => endSession());

async function openDialog() {
  renderApp(<ShareWithGroup movieId={5} movieTitle="Heat" />);
  const button = screen.getByRole('button', { name: 'Share with a group' });
  // Disabled until the session is restored.
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
  await userEvent.click(button);
}

describe('share with a group', () => {
  it('sends a recommendation with its note, and the watchlist on its own', async () => {
    signedIn();
    const sent: unknown[] = [];
    server.use(
      http.get(`${API}/groups`, () => HttpResponse.json([groupDto(3, { name: 'Night Owls' })])),
      http.put(`${API}/groups/3/movies/5`, async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(groupFilmDto(5, { mine: true }));
      }),
    );
    await openDialog();
    await userEvent.type(await screen.findByLabelText('Note with your recommendation (optional), Night Owls'), '  Watch it  ');
    await userEvent.click(screen.getByRole('button', { name: 'Recommend to Night Owls' }));
    await screen.findByText('Recommended to the group.');
    await userEvent.click(screen.getByRole('button', { name: 'Add to the Night Owls watchlist' }));
    await screen.findByText('Added to the group watchlist.');
    expect(sent).toEqual([{ recommended: true, note: 'Watch it' }, { on_watchlist: true }]);
  });

  it('with no groups, points to the groups page', async () => {
    signedIn();
    server.use(http.get(`${API}/groups`, () => HttpResponse.json([])));
    await openDialog();
    expect(await screen.findByRole('link', { name: 'Find or start a group' })).toHaveAttribute('href', '/groups');
  });
});
