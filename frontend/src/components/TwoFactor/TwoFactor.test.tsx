import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { endSession } from '../../api/client';
import { SettingsPage } from '../../pages/SettingsPage';
import { authBody } from '../../test/fixtures';
import { renderApp, signedIn } from '../../test/render';
import { API, server } from '../../test/server';

const SECRET = 'JBSWY3DPEHPK3PXP';
const CODES = ['AAAA-BBBB-CCCC-DDDD', 'EEEE-FFFF-GGGG-HHHH'];
const wrong = (code: string) => () => HttpResponse.json({ detail: 'x', code }, { status: 403 });

let state: { available: boolean; enabled: boolean; recovery_codes_left: number };
function answers(path: string, ...replies: (() => Response)[]) {
  const sent: unknown[] = [];
  server.use(
    http.post(`${API}/me/two-factor/${path}`, async ({ request }) => {
      sent.push(await request.json());
      return replies[Math.min(sent.length, replies.length) - 1]();
    }),
  );
  return sent;
}

beforeEach(() => {
  signedIn();
  state = { available: true, enabled: false, recovery_codes_left: 0 };
  server.use(
    http.get(`${API}/me/two-factor`, () => HttpResponse.json(state)),
    http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
    http.get(`${API}/auth/sessions`, () => HttpResponse.json([])),
  );
});
afterEach(() => endSession());

const open = () => renderApp(<SettingsPage />, { at: '/settings/account', path: '/settings/:section?' });
const press = async (name: string) => userEvent.click(await screen.findByRole('button', { name }));
const dialog = () => within(screen.getByRole('dialog'));

describe('setting up two-factor sign-in', () => {
  it('password, QR code, first code, recovery codes; and only then done', async () => {
    const copied = vi.fn(async () => {});
    vi.spyOn(console, 'log');
    const setups = answers('setup', wrong('wrong_password'), () =>
      HttpResponse.json({ secret: SECRET, otpauth_uri: 'otpauth://x', qr_svg: 'data:image/svg+xml,x' }),
    );
    const enables = answers('enable', wrong('wrong_code'), () => {
      state = { available: true, enabled: true, recovery_codes_left: 2 };
      return HttpResponse.json({ ...authBody(), recovery_codes: CODES });
    });
    open();
    await press('Set up');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: copied }, configurable: true });

    const password = dialog().getByLabelText('Your password');
    expect(password).toHaveFocus();
    await userEvent.type(password, 'wrong');
    await userEvent.click(dialog().getByRole('button', { name: 'Continue' }));
    expect(await dialog().findByRole('alert')).toHaveTextContent(/password isn’t right/);
    expect(password).toHaveFocus();
    await userEvent.type(password, ' right');
    await userEvent.click(dialog().getByRole('button', { name: 'Continue' }));

    expect(await dialog().findByRole('img', { name: /QR code/ })).toHaveAttribute('src', 'data:image/svg+xml,x');
    expect(dialog().getByText('JBSW Y3DP EHPK 3PXP')).toBeInTheDocument();
    await userEvent.click(dialog().getByRole('button', { name: 'Copy key' }));
    expect(copied).toHaveBeenCalledWith(SECRET);
    expect(await dialog().findByText('Copied')).toBeInTheDocument();

    const code = dialog().getByLabelText('Code from the app');
    await userEvent.type(code, '111 111');
    await userEvent.click(dialog().getByRole('button', { name: 'Switch on' }));
    expect(await dialog().findByRole('alert')).toHaveTextContent(/that code isn’t right/i);
    await userEvent.clear(code);
    await userEvent.type(code, '222222');
    await userEvent.click(dialog().getByRole('button', { name: 'Switch on' }));

    expect(await dialog().findByText(CODES[0])).toBeInTheDocument();
    await userEvent.click(dialog().getByRole('button', { name: 'Copy all' }));
    expect(copied).toHaveBeenLastCalledWith(CODES.join('\n'));
    // Neither Escape nor the button closes it before the codes are saved.
    await userEvent.keyboard('{Escape}');
    expect(dialog().getByText(CODES[0])).toBeInTheDocument();
    expect(dialog().getByRole('alert')).toHaveTextContent(/save the codes first/i);
    expect(dialog().getByRole('checkbox')).toHaveFocus();
    // Nor do Back, a reload or closing the tab.
    fireEvent.popState(window);
    expect(dialog().getByText(CODES[0])).toBeInTheDocument();
    expect(fireEvent(window, new Event('beforeunload', { cancelable: true }))).toBe(false);
    await userEvent.click(dialog().getByRole('checkbox'));
    await userEvent.click(dialog().getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByText(CODES[0])).not.toBeInTheDocument());

    expect(await screen.findByText(/2 unused recovery codes left/)).toBeInTheDocument();
    expect(setups).toEqual([{ password: 'wrong' }, { password: 'wrong right' }]);
    expect(enables).toEqual([{ code: '111111' }, { code: '222222' }]);
    // None of it stays in the browser or the console.
    const kept = JSON.stringify({ ...localStorage, ...sessionStorage }) + window.location.href;
    expect(kept).not.toContain(SECRET);
    expect(kept).not.toContain(CODES[0]);
    expect(console.log).not.toHaveBeenCalled();
  });

  it('is not offered when the server has it switched off', async () => {
    server.use(http.get(`${API}/features`, () => HttpResponse.json({ email: true, two_factor: false })));
    open();
    expect(await screen.findByText(/isn’t possible at the moment/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Set up' })).not.toBeInTheDocument();
  });
});

describe('with two-factor sign-in on', () => {
  beforeEach(() => {
    state = { available: true, enabled: true, recovery_codes_left: 2 };
  });

  it('can be switched off with password and code, even when setting it up is switched off', async () => {
    server.use(http.get(`${API}/features`, () => HttpResponse.json({ email: true, two_factor: false })));
    const sent = answers('disable', wrong('wrong_code'), () => {
      state = { available: true, enabled: false, recovery_codes_left: 0 };
      return new HttpResponse(null, { status: 204 });
    });
    open();
    await press('Switch off');
    await userEvent.click(dialog().getByRole('button', { name: 'Switch off' }));
    expect(dialog().getAllByRole('alert')).toHaveLength(2);
    await userEvent.type(dialog().getByLabelText('Your password'), 'pw');
    await userEvent.type(dialog().getByLabelText('Code'), '123456');
    await userEvent.click(dialog().getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(dialog().getByLabelText('Code')).toHaveFocus());
    expect(dialog().getByLabelText('Your password')).toHaveValue('pw');
    await userEvent.clear(dialog().getByLabelText('Code'));
    await userEvent.type(dialog().getByLabelText('Code'), 'abcd-efgh-2345-mnop');
    await userEvent.click(dialog().getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Switch off' })).not.toBeInTheDocument());
    expect(sent.at(-1)).toEqual({ password: 'pw', code: 'ABCDEFGH2345MNOP' });
  });

  it('warns when few recovery codes are left, and makes new ones', async () => {
    answers('recovery-codes', () => {
      state = { ...state, recovery_codes_left: 10 };
      return HttpResponse.json({ recovery_codes: CODES });
    });
    open();
    expect(await screen.findByText(/make new ones before they run out/i)).toBeInTheDocument();
    await press('New recovery codes');
    await userEvent.type(dialog().getByLabelText('Your password'), 'pw');
    await userEvent.type(dialog().getByLabelText('Code'), '123456');
    await userEvent.click(dialog().getByRole('button', { name: 'Make new codes' }));
    await userEvent.click(await dialog().findByRole('checkbox'));
    await userEvent.click(dialog().getByRole('button', { name: 'Done' }));
    expect(await screen.findByText('10 unused recovery codes left.')).toBeInTheDocument();
  });
});
