import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { endSession } from '../../api/client';
import { renderApp, signedIn } from '../../test/render';
import { API, server } from '../../test/server';
import { ProfileMenu } from './ProfileMenu';

let logouts = 0;

beforeEach(() => {
  logouts = 0;
  signedIn();
  server.use(
    http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
    http.post(`${API}/auth/logout`, () => {
      logouts++;
      return new HttpResponse(null, { status: 204 });
    }),
  );
});
afterEach(() => endSession());

async function askToSignOut() {
  renderApp(<ProfileMenu />);
  const menu = screen.getByRole('button', { name: 'Account menu' });
  await userEvent.click(menu);
  await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
  return { menu, dialog: await screen.findByRole('dialog', { name: 'Do you really want to sign out?' }) };
}

describe('signing out from the menu', () => {
  it.each(['Cancel', 'Close'])('asks first, and "%s" keeps you signed in', async (button) => {
    const { menu, dialog } = await askToSignOut();
    expect(logouts).toBe(0);
    await userEvent.click(within(dialog).getByRole('button', { name: button }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(menu).toHaveFocus();
    expect(logouts).toBe(0);
    expect(localStorage.getItem('reelmind.hasSession')).toBe('1');
  });

  it('signs out once you confirm', async () => {
    const { menu, dialog } = await askToSignOut();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(logouts).toBe(1));
    expect(localStorage.getItem('reelmind.hasSession')).toBeNull();
    await userEvent.click(menu);
    expect(await screen.findByRole('button', { name: 'Log in' })).toBeInTheDocument();
  });
});
