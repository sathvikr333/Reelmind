import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { endSession } from '../../api/client';
import { renderApp, signedIn } from '../../test/render';
import { API, server } from '../../test/server';
import { Sidebar } from './Sidebar';

let logouts = 0;
const setOpen = vi.fn();
const sidebar = () => <Sidebar open setOpen={setOpen} asDrawer={false} openerRef={createRef()} onUnread={() => {}} />;

beforeEach(() => {
  logouts = 0;
  setOpen.mockClear();
  signedIn();
  server.use(
    http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
    http.get(`${API}/me/notifications`, () => HttpResponse.json({ items: [], next_cursor: null, unread: 0 })),
    http.post(`${API}/auth/logout`, () => {
      logouts++;
      return new HttpResponse(null, { status: 204 });
    }),
  );
});
afterEach(() => endSession());

async function askToSignOut() {
  renderApp(sidebar());
  const button = await screen.findByRole('button', { name: 'Sign out' });
  await userEvent.click(button);
  return { button, dialog: await screen.findByRole('dialog', { name: 'Do you really want to sign out?' }) };
}

describe('signing out', () => {
  it.each(['Cancel', 'Close'])('asks first, and "%s" keeps you signed in', async (answer) => {
    const { button, dialog } = await askToSignOut();
    expect(logouts).toBe(0);
    await userEvent.click(within(dialog).getByRole('button', { name: answer }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(button).toHaveFocus();
    expect(logouts).toBe(0);
    expect(localStorage.getItem('reelmind.hasSession')).toBe('1');
  });

  it('Escape in the question closes the question, not the sidebar', async () => {
    const { button } = await askToSignOut();
    setOpen.mockClear();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(button).toHaveFocus());
    expect(setOpen).not.toHaveBeenCalledWith(false);
  });

  it('the mouse moving onto the question has left the sidebar', async () => {
    const { button, dialog } = await askToSignOut();
    fireEvent.pointerOut(button, { pointerType: 'mouse', relatedTarget: dialog });
    await waitFor(() => expect(setOpen).toHaveBeenLastCalledWith(false));
  });

  it('signs out once you confirm, and the same button then logs in', async () => {
    const { button, dialog } = await askToSignOut();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(logouts).toBe(1));
    expect(localStorage.getItem('reelmind.hasSession')).toBeNull();
    await waitFor(() => expect(button).toHaveAccessibleName('Log in or sign up'));
    expect(button).toHaveFocus();
  });
});

it('links to your public profile', async () => {
  renderApp(sidebar());
  expect(await screen.findByRole('link', { name: /your public profile/i })).toHaveAttribute('href', '/u/ada');
});
