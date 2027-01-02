import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { endSession } from '../../api/client';
import { deferred } from '../../test/fixtures';
import { SettingsPage } from '../../pages/SettingsPage';
import { personDto, settingsDto } from '../../test/fixtures';
import { renderApp, signedIn } from '../../test/render';
import { API, server } from '../../test/server';

const open = (section = '', { toasts = false } = {}) =>
  renderApp(<SettingsPage />, { at: `/settings/${section}`, path: '/settings/:section?', toasts });

/** Collects the JSON bodies sent to one address. */
function record(method: 'patch' | 'post', path: string, reply: () => Response) {
  const sent: unknown[] = [];
  server.use(
    http[method](`${API}${path}`, async ({ request }) => {
      sent.push(await request.json());
      return reply();
    }),
  );
  return sent;
}
const privacyOk = () => HttpResponse.json(settingsDto().privacy);
const preferencesOk = () => HttpResponse.json(settingsDto().preferences);
const broken = () => new HttpResponse(null, { status: 500 });
const noContent = () => new HttpResponse(null, { status: 204 });

beforeEach(() => {
  server.use(
    http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
    http.get(`${API}/me/blocks`, () => HttpResponse.json([])),
    http.get(`${API}/auth/sessions`, () => HttpResponse.json([])),
    http.get(`${API}/genres`, () => HttpResponse.json(['Drama', 'Horror'])),
  );
});
afterEach(() => endSession());

describe('privacy', () => {
  beforeEach(() => signedIn());

  it('is the default, also for an unknown section', async () => {
    open('nonsense');
    expect(await screen.findByLabelText('Profile')).toHaveValue('public');
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it.each([
    ['Profile', 'connections', 'profile_visibility'],
    ['Watchlist', 'public', 'watchlist_visibility'],
    ['Watched films and diary', 'private', 'watched_visibility'],
    ['Ratings', 'private', 'ratings_visibility'],
    ['Reviews', 'connections', 'reviews_visibility'],
    ['Connections', 'public', 'connections_visibility'],
    ['Who can send you connection requests', 'mutuals', 'connect_from'],
    ['Who can invite you to groups', 'nobody', 'invite_from'],
  ])('%s saves just that setting', async (label, value, field) => {
    const sent = record('patch', '/me/settings/privacy', privacyOk);
    open('privacy');
    await userEvent.selectOptions(await screen.findByLabelText(label), value);
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(sent).toEqual([{ [field]: value }]);
  });

  it('search discovery is a switch', async () => {
    const sent = record('patch', '/me/settings/privacy', privacyOk);
    open('privacy');
    await userEvent.click(await screen.findByRole('switch', { name: /member search/i }));
    await screen.findByText('Saved');
    expect(sent).toEqual([{ discoverable: false }]);
  });

  it('a failed save is put back and reported', async () => {
    record('patch', '/me/settings/privacy', broken);
    open('privacy');
    const profile = await screen.findByLabelText('Profile');
    await userEvent.selectOptions(profile, 'private');
    expect(await screen.findByText(/put back/i)).toHaveAttribute('role', 'status');
    expect(profile).toHaveValue('public');
  });

  it('a failed load offers a retry, not a form of defaults', async () => {
    server.use(http.get(`${API}/me/settings`, broken));
    open('privacy');
    expect(await screen.findByRole('button', { name: /try again/i })).toBeInTheDocument();
    expect(screen.queryByLabelText('Profile')).not.toBeInTheDocument();
  });

  it('unblocks a member', async () => {
    let gone = '';
    server.use(
      http.get(`${API}/me/blocks`, () => HttpResponse.json([personDto('zed')])),
      http.delete(`${API}/me/blocks/:name`, ({ params }) => {
        gone = String(params.name);
        return noContent();
      }),
    );
    open('privacy');
    await userEvent.click(await screen.findByRole('button', { name: 'Unblock @zed' }));
    expect(await screen.findByText('Unblocked @zed.')).toBeInTheDocument();
    expect(screen.getByText(/haven’t blocked anyone/i)).toBeInTheDocument();
    expect(gone).toBe('zed');
  });
});

describe('account and security', () => {
  beforeEach(() => signedIn());

  it('deleting needs the password, and shows why it was refused', async () => {
    const sent = record('post', '/auth/delete-account', () =>
      HttpResponse.json({ detail: "That password isn't right.", code: 'wrong_password' }, { status: 403 }),
    );
    open('account');
    await userEvent.click(await screen.findByRole('button', { name: 'Delete my account' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete for good' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Enter your password.');
    expect(sent).toEqual([]);
    await userEvent.type(within(dialog).getByLabelText('Your password'), 'nope');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete for good' }));
    expect(await within(dialog).findByText('That password isn’t right.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Your password')).toHaveFocus();
    expect(sent).toEqual([{ password: 'nope' }]);
  });

  it('offers verification only when the server can send email', async () => {
    let asked = 0;
    server.use(
      http.post(`${API}/auth/email/verify-request`, () => {
        asked++;
        return HttpResponse.json({ status: 'sent' }, { status: 202 });
      }),
    );
    open('account');
    await userEvent.click(await screen.findByRole('button', { name: 'Send verification email' }));
    expect(await screen.findByText(/check your inbox/i)).toBeInTheDocument();
    expect(asked).toBe(1);
  });

  it('says so when email is off', async () => {
    server.use(http.get(`${API}/features`, () => HttpResponse.json({ email: false, avatars: true })));
    open('account');
    expect(await screen.findByText(/verification isn’t available/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send verification email' })).not.toBeInTheDocument();
  });

  it('checks the two new passwords match before sending', async () => {
    open('account');
    await userEvent.type(await screen.findByLabelText('Current password'), 'oldpass1');
    await userEvent.type(screen.getByLabelText('New password'), 'newpass123');
    await userEvent.type(screen.getByLabelText('New password again'), 'newpass124');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/don’t match/i);
  });

  it('signs one device out', async () => {
    const device = (id: string, name: string, current: boolean) => ({
      id,
      device: name,
      current,
      started_at: '2026-01-01T00:00:00Z',
      last_active_at: '2026-01-02T00:00:00Z',
    });
    let ended = '';
    server.use(
      http.get(`${API}/auth/sessions`, () =>
        HttpResponse.json([device('a', 'Chrome on Windows', true), device('b', 'Safari on iPhone', false)]),
      ),
      http.delete(`${API}/auth/sessions/:id`, ({ params }) => {
        ended = String(params.id);
        return noContent();
      }),
    );
    open('account');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out Safari on iPhone' }));
    const dialog = screen.getByRole('dialog', { name: 'Do you really want to sign out Safari on iPhone?' });
    expect(ended).toBe(''); // nothing happens before the answer
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('Signed out Safari on iPhone.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out Safari on iPhone' })).not.toBeInTheDocument();
    expect(ended).toBe('b');
  });

  it('a device that could not be signed out stays listed, and the dialog says why', async () => {
    server.use(
      http.get(`${API}/auth/sessions`, () =>
        HttpResponse.json([
          { id: 'b', device: 'Safari on iPhone', current: false, started_at: '2026-01-01T00:00:00Z', last_active_at: '2026-01-02T00:00:00Z' },
        ]),
      ),
      http.delete(`${API}/auth/sessions/:id`, () => new HttpResponse(null, { status: 500 })),
    );
    open('account');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out Safari on iPhone' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sign out' }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(/please try again/i);
    expect(screen.getByRole('button', { name: 'Sign out Safari on iPhone' })).toBeInTheDocument();
  });

  it('log out everywhere signs you out here too', async () => {
    let calls = 0;
    server.use(
      http.post(`${API}/auth/logout-all`, () => {
        calls++;
        return noContent();
      }),
      http.post(`${API}/auth/logout`, noContent),
    );
    open('account');
    await userEvent.click(await screen.findByRole('button', { name: 'Log out everywhere' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Log out everywhere' }));
    await waitFor(() => expect(localStorage.getItem('reelmind.hasSession')).toBeNull());
    expect(calls).toBe(1);
  });
});

describe('notifications and preferences', () => {
  it('a notification switch sends only itself', async () => {
    signedIn();
    const sent = record('patch', '/me/settings/preferences', preferencesOk);
    open('notifications');
    await userEvent.click(await screen.findByRole('switch', { name: /group invitations/i }));
    await screen.findByText('Saved');
    expect(sent).toEqual([{ notify_group_invite: false }]);
  });

  it('quick genre picks reach the server in order', async () => {
    signedIn();
    const sent = record('patch', '/me/settings/preferences', preferencesOk);
    open('preferences');
    await userEvent.click(await screen.findByRole('button', { name: 'Drama' }));
    await userEvent.click(screen.getByRole('button', { name: 'Horror' }));
    await waitFor(() => expect(sent.at(-1)).toEqual({ favourite_genres: ['Drama', 'Horror'] }));
    expect(screen.getByRole('button', { name: 'Horror' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('a queued save is dropped if the account changes first', async () => {
    signedIn();
    const slow = deferred();
    const sent: unknown[] = [];
    server.use(
      http.patch(`${API}/me/settings/preferences`, async ({ request }) => {
        sent.push(await request.json());
        await slow.promise;
        return preferencesOk();
      }),
    );
    open('preferences');
    await userEvent.click(await screen.findByRole('button', { name: 'Drama' }));
    await userEvent.click(screen.getByRole('button', { name: 'Horror' })); // waits its turn
    await waitFor(() => expect(sent).toHaveLength(1));
    endSession();
    slow.resolve();
    await new Promise((done) => setTimeout(done, 50));
    expect(sent).toEqual([{ favourite_genres: ['Drama'] }]);
  });

  it('a failed preference is put back', async () => {
    signedIn();
    record('patch', '/me/settings/preferences', broken);
    open('preferences', { toasts: true });
    const autoplay = await screen.findByRole('switch', { name: /autoplay/i });
    await userEvent.click(autoplay);
    expect(await screen.findByText(/put back/i)).toBeInTheDocument();
    expect(autoplay).toBeChecked();
  });

  it('guests can set preferences, but are asked to sign in for the rest', async () => {
    const view = open('preferences');
    await userEvent.click(await screen.findByRole('switch', { name: /reduce motion/i }));
    expect(JSON.parse(localStorage.getItem('reelmind.preferences')!)).toEqual({ reduceMotion: true });
    view.unmount();
    document.documentElement.removeAttribute('data-reduce-motion');
    open('account');
    expect(screen.getByText(/sign in to change these settings/i)).toBeInTheDocument();
  });
});
