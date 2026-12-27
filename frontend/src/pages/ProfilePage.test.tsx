import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from '../api/client';
import { deferred } from '../test/fixtures';
import { renderApp, signedIn } from '../test/render';
import { API, server } from '../test/server';
import { ProfilePage } from './ProfilePage';

afterEach(() => endSession());

describe('editing your profile', () => {
  it('keeps what you type during a save, and sends only once', async () => {
    signedIn();
    const slow = deferred();
    const sent: unknown[] = [];
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.get(`${API}/users/ada`, () =>
        HttpResponse.json({ username: 'ada', display_name: null, bio: null, joined: null, counts: {} }),
      ),
      http.patch(`${API}/users/me`, async ({ request }) => {
        sent.push(await request.json());
        await slow.promise;
        return HttpResponse.json({});
      }),
    );
    renderApp(<ProfilePage />);
    const name = await screen.findByRole('textbox', { name: 'Display name' });
    await userEvent.type(name, 'Ada');
    const save = screen.getByRole('button', { name: 'Save changes' });
    await userEvent.click(save);
    await userEvent.type(name, ' L{Enter}'); // Enter would submit again
    await userEvent.click(save);
    expect(save).toHaveAttribute('aria-disabled', 'true');
    slow.resolve();
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(name).toHaveValue('Ada L');
    expect(sent).toEqual([{ display_name: 'Ada' }]);
    // The later typing is still unsaved, so it can be saved now.
    expect(screen.getByRole('button', { name: 'Save changes' })).not.toHaveAttribute('aria-disabled');
  });
});
