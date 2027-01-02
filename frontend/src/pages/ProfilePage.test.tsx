import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from '../api/client';
import { authBody, deferred } from '../test/fixtures';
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
        return HttpResponse.json({ ...authBody().user, display_name: 'Ada' });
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

  function openWith(answer: (body: unknown) => Response) {
    signedIn();
    const sent: unknown[] = [];
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.get(`${API}/users/ada`, () =>
        HttpResponse.json({ username: 'ada', display_name: 'Ada', bio: 'Old', joined: null, counts: {} }),
      ),
      http.patch(`${API}/users/me`, async ({ request }) => {
        const body = await request.json();
        sent.push(body);
        return answer(body);
      }),
    );
    renderApp(<ProfilePage />);
    return sent;
  }
  const retype = async (name: string, text: string) => {
    const input = await screen.findByRole('textbox', { name });
    await userEvent.clear(input);
    await userEvent.type(input, text);
    return input;
  };
  const save = () => userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

  it('a new username shows at once, in the form and in the links to you', async () => {
    const sent = openWith(() => HttpResponse.json({ ...authBody(1, 'ada_l').user, display_name: 'Ada' }));
    await retype('Username', 'ada_l');
    await save();
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(sent).toEqual([{ username: 'ada_l' }]); // only what changed
    expect(screen.getByRole('link', { name: 'View public profile' })).toHaveAttribute('href', '/u/ada_l');
    expect(screen.getByRole('textbox', { name: 'Bio' })).toHaveValue('Old');
  });

  it('a taken username is explained next to the field, and nothing is lost', async () => {
    openWith(() => HttpResponse.json({ detail: 'That username is taken.' }, { status: 409 }));
    const input = await retype('Username', 'bob');
    await retype('Bio', 'New bio');
    await save();
    expect(await screen.findByRole('alert')).toHaveTextContent('That username is taken.');
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('textbox', { name: 'Bio' })).toHaveValue('New bio');
  });

  it.each([
    [429, /too many username changes or tries.*5 hours/i],
    [422, /check it and try again/i],
    [500, /on our side, not with what you typed.*mention req-1/i],
  ])('says what went wrong after a %i', async (status, message) => {
    openWith(() =>
      HttpResponse.json({ detail: 'x', request_id: 'req-1' }, { status, headers: { 'Retry-After': '17000' } }),
    );
    await retype('Username', 'someone');
    await save();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
  });

  it('a refused field gets our own words, never the server’s technical ones', async () => {
    openWith(() =>
      HttpResponse.json(
        { detail: 'bio: String should…', errors: [{ field: 'bio', message: 'String should have at most 300 characters' }] },
        { status: 422 },
      ),
    );
    const bio = await retype('Bio', 'New bio');
    await save();
    expect(await screen.findByRole('alert')).toHaveTextContent('Use at most 300 characters.');
    expect(bio).toHaveFocus();
    expect(bio).toHaveValue('New bio');
    expect(screen.queryByText(/string should/i)).not.toBeInTheDocument();
  });

  it('pasted text that is too long is kept, and counted', async () => {
    const sent = openWith(() => HttpResponse.json({}));
    const bio = await screen.findByRole('textbox', { name: 'Bio' });
    await userEvent.clear(bio);
    await userEvent.click(bio);
    await userEvent.paste('🎬'.repeat(302)); // as the server counts: 302, not 604
    expect(screen.queryByRole('alert')).not.toBeInTheDocument(); // still typing
    await userEvent.tab();
    await userEvent.click(document.body);
    await save();
    expect(screen.getByRole('alert')).toHaveTextContent('That’s 2 characters too long.');
    expect(screen.getByText('302/300')).toBeInTheDocument();
    expect(bio).toHaveFocus();
    expect(sent).toEqual([]);
  });

  it('an impossible username is refused without asking the server', async () => {
    const sent = openWith(() => HttpResponse.json({}));
    await retype('Username', 'a b');
    await save();
    expect(screen.getByRole('alert')).toHaveTextContent(/3 to 30 letters/);
    expect(sent).toEqual([]);
  });

  it('a profile that could not be loaded is an error, not an empty form', async () => {
    signedIn();
    server.use(
      http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
      http.get(`${API}/users/ada`, () => new HttpResponse(null, { status: 500 })),
    );
    renderApp(<ProfilePage />);
    expect(await screen.findByText(/couldn’t load your profile/i)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});
