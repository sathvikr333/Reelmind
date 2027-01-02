import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { endSession } from '../../api/client';
import { personDto } from '../../test/fixtures';
import { renderApp, signedIn } from '../../test/render';
import { API, server } from '../../test/server';
import { AppShell } from './AppShell';

/** jsdom has no screen: say which media queries are true. */
function screenIs(kind: 'laptop' | 'tablet' | 'phone') {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width: 820px') ? kind === 'phone' : query.includes('hover: hover') && kind === 'laptop',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
}

const sidebar = () => document.getElementById('sidebar')!;
const isOpen = () => sidebar().classList.contains('is-open');
const mouse = { pointerType: 'mouse' };

let loads = 0;
beforeEach(() => {
  loads = 0;
  server.use(
    http.get(`${API}/genres`, () => HttpResponse.json(['Action', 'Drama'])),
    http.get(`${API}/me/watchlist`, () => HttpResponse.json([])),
    http.get(`${API}/me/notifications`, () => {
      loads++;
      const item = { id: 5, kind: 'connection_request', actor: personDto('bob'), group: null, movie: null };
      return HttpResponse.json({
        items: [{ ...item, created_at: '2026-01-01T00:00:00Z', read: false }],
        next_cursor: null,
        unread: 3,
      });
    }),
    http.post(`${API}/me/notifications/read`, () => new HttpResponse(null, { status: 204 })),
  );
});
afterEach(() => endSession());

describe('sidebar with a mouse', () => {
  beforeEach(() => screenIs('laptop'));

  it('is narrow, widens while the mouse is over it, and has no button for it', async () => {
    renderApp(<AppShell />);
    expect(isOpen()).toBe(false);
    expect(screen.queryByRole('button', { name: 'Expand' })).not.toBeInTheDocument();
    fireEvent.pointerEnter(sidebar(), mouse);
    await waitFor(() => expect(isOpen()).toBe(true));
    fireEvent.pointerLeave(sidebar(), mouse);
    await waitFor(() => expect(isOpen()).toBe(false));
  });

  it('does not open when the mouse only crosses it', async () => {
    renderApp(<AppShell />);
    fireEvent.pointerEnter(sidebar(), mouse);
    fireEvent.pointerLeave(sidebar(), mouse);
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(isOpen()).toBe(false);
  });

  it('opens for the keyboard; Escape narrows it until you leave', async () => {
    renderApp(<AppShell />);
    await userEvent.tab(); // the skip link
    await userEvent.tab();
    expect(sidebar()).toContainElement(document.activeElement as HTMLElement);
    expect(isOpen()).toBe(true);
    await userEvent.keyboard('{Escape}');
    expect(isOpen()).toBe(false);
    await userEvent.tab(); // still inside
    expect(isOpen()).toBe(false);
  });

  it('keeps every link named while it is narrow', () => {
    renderApp(<AppShell />);
    const names = within(screen.getByRole('navigation', { name: 'Main' }))
      .getAllByRole('link')
      .map((link) => link.textContent);
    expect(names).toEqual(['Home', 'Watchlist', 'Groups', 'Connections', 'Analytics', 'Profile', 'Settings']);
  });

  it('stays open while the notifications are open', async () => {
    signedIn();
    renderApp(<AppShell />);
    fireEvent.pointerEnter(sidebar(), mouse);
    await userEvent.click(await screen.findByRole('button', { name: 'Notifications, 3 unread' }));
    fireEvent.pointerLeave(sidebar(), mouse);
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(isOpen()).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Close notifications' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Notifications' })).not.toBeInTheDocument());
  });
});

describe('sidebar on a tablet', () => {
  it('opens and closes with a tap, never by "hovering" finger', async () => {
    screenIs('tablet');
    renderApp(<AppShell />);
    fireEvent.pointerEnter(sidebar(), { pointerType: 'touch' });
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(isOpen()).toBe(false);

    const button = screen.getByRole('button', { name: 'Expand' });
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(isOpen()).toBe(true);
    fireEvent.pointerDown(document.body);
    expect(isOpen()).toBe(false);
  });
});

describe('menu on a phone', () => {
  beforeEach(() => screenIs('phone'));
  const open = async () => {
    const button = screen.getByRole('button', { name: /^menu/i });
    await userEvent.click(button);
    return { button, menu: screen.getByRole('dialog', { name: 'Menu' }) };
  };

  it('is out of reach until opened; then the page behind it is', async () => {
    renderApp(<AppShell />);
    const page = document.querySelector('.shell__content')!;
    expect(sidebar()).toHaveAttribute('inert');
    const { button, menu } = await open();
    expect(menu).not.toHaveAttribute('inert');
    expect(page).toHaveAttribute('inert');
    expect(within(menu).getByRole('button', { name: 'Close menu' })).toHaveFocus();

    await userEvent.keyboard('{Escape}');
    expect(sidebar()).toHaveAttribute('inert');
    expect(page).not.toHaveAttribute('inert');
    expect(button).toHaveFocus();
  });

  it.each(['the dark area', 'a link'])('closes on %s', async (what) => {
    renderApp(<AppShell />);
    const { menu } = await open();
    if (what === 'a link') await userEvent.click(within(menu).getByRole('link', { name: 'Settings' }));
    else fireEvent.click(document.querySelector('.sidebar-scrim')!);
    expect(isOpen()).toBe(false);
  });

  it('closes before the log-in dialog opens, which gives focus back to the menu button', async () => {
    renderApp(<AppShell />);
    const { button, menu } = await open();
    await userEvent.click(within(menu).getByRole('button', { name: 'Log in or sign up' }));
    expect(isOpen()).toBe(false);
    const dialog = await screen.findByRole('dialog', { name: /log in|sign/i });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(button).toHaveFocus());
  });

  it('shows unread notifications on the menu button, from one request', async () => {
    signedIn();
    renderApp(<AppShell />);
    await userEvent.click(await screen.findByRole('button', { name: 'Menu, 3 unread notifications' }));
    await userEvent.click(screen.getByRole('button', { name: 'Notifications, 3 unread' }));
    expect(await screen.findByRole('link', { name: /bob wants to connect/ })).toBeInTheDocument();
    expect(loads).toBe(1);
    // Escape closes the notifications first, and only then the menu.
    await userEvent.keyboard('{Escape}');
    expect(isOpen()).toBe(true);
    await userEvent.keyboard('{Escape}');
    expect(isOpen()).toBe(false);
  });
});

it('phone filters have a Done button', async () => {
  screenIs('phone');
  renderApp(<AppShell />);
  await userEvent.click(screen.getByRole('searchbox'));
  await userEvent.click(await screen.findByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument());
  expect(screen.getByRole('searchbox')).not.toHaveFocus();
});

describe('search box', () => {
  beforeEach(() => screenIs('laptop'));
  const box = () => screen.getByRole('searchbox', { name: 'Search films' });
  const chips = () => screen.queryByRole('group', { name: 'Browse by genre, decade or rating' });

  it('has no buttons beside it, and "/" still jumps to it', async () => {
    renderApp(<AppShell />);
    expect(within(screen.getByRole('banner')).queryAllByRole('button')).toEqual([]);
    await userEvent.keyboard('/');
    expect(box()).toHaveFocus();
  });

  it('offers the filters while it is empty, and they stay open as you pick', async () => {
    renderApp(<AppShell />);
    await userEvent.click(box());
    await userEvent.click(await screen.findByRole('button', { name: 'Drama' }));
    expect(screen.getByRole('button', { name: 'Drama' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(screen.getByRole('button', { name: 'Drama' })).toHaveAttribute('aria-pressed', 'false');
    expect(box()).toHaveFocus();
    await userEvent.type(box(), 'dune');
    await waitFor(() => expect(chips()).not.toBeInTheDocument());
  });

  it('Escape closes the filters and keeps you in the box; Tab past them closes them', async () => {
    renderApp(<AppShell />);
    await userEvent.click(box());
    (await screen.findByRole('button', { name: 'Drama' })).focus();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(chips()).not.toBeInTheDocument());
    expect(box()).toHaveFocus();

    await userEvent.click(box());
    expect(chips()).toBeInTheDocument();
    act(() => screen.getByRole('main').focus());
    await waitFor(() => expect(chips()).not.toBeInTheDocument());
  });
});
