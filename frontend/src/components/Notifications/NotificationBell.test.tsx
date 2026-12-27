import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { endSession } from '../../api/client';
import { personDto } from '../../test/fixtures';
import { renderApp, signedIn } from '../../test/render';
import { API, server } from '../../test/server';
import { NotificationBell } from './NotificationBell';

const item = (id: number, read = false) => ({
  id,
  kind: 'connection_request',
  actor: personDto(`user${id}`),
  group: null,
  movie: null,
  created_at: '2026-01-01T00:00:00Z',
  read,
});

function answers(items: object[], unread: number) {
  const seen = { loads: 0, marked: [] as string[] };
  server.use(
    http.get(`${API}/me/notifications`, () => {
      seen.loads++;
      return HttpResponse.json({ items, next_cursor: null, unread });
    }),
    http.post(`${API}/me/notifications/read`, ({ request }) => {
      seen.marked.push(new URL(request.url).searchParams.get('up_to')!);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return seen;
}

afterEach(() => {
  endSession();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('notification bell', () => {
  it('renders nothing for a guest', () => {
    const { container } = renderApp(<NotificationBell />);
    expect(container).toBeEmptyDOMElement();
  });

  it('caps the badge at 9+, marks up to the newest id on opening and keeps them looking new', async () => {
    signedIn();
    const seen = answers([item(42), item(41), item(7, true)], 12);
    renderApp(<NotificationBell />);
    const bell = await screen.findByRole('button', { name: 'Notifications, 12 unread' });
    expect(bell).toHaveTextContent('9+');
    expect(seen.marked).toEqual([]);

    await userEvent.click(bell);
    await waitFor(() => expect(seen.marked).toEqual(['42']));
    expect(screen.getByRole('button', { name: 'Notifications' })).not.toHaveTextContent('9+');
    expect(screen.getAllByText('New')).toHaveLength(2);
    expect(screen.getByRole('link', { name: /user42 wants to connect/ })).toHaveAttribute('href', '/connections');

    // Escape closes and gives the focus back; the next opening is no longer new.
    await userEvent.keyboard('{Escape}');
    const closed = screen.getByRole('button', { name: 'Notifications' });
    expect(closed).toHaveFocus();
    await userEvent.click(closed);
    expect(screen.queryByText('New')).not.toBeInTheDocument();
    expect(seen.marked).toEqual(['42']);
  });

  it('does not poll; it reloads only when the tab returns after two minutes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signedIn();
    const seen = answers([], 0);
    renderApp(<NotificationBell />);
    await waitFor(() => expect(seen.loads).toBe(1));
    const comeBack = () => act(() => void document.dispatchEvent(new Event('visibilitychange')));

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    comeBack();
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(seen.loads).toBe(1);

    comeBack();
    await waitFor(() => expect(seen.loads).toBe(2));
  });

  it('a failed load is not an empty list', async () => {
    signedIn();
    server.use(http.get(`${API}/me/notifications`, () => new HttpResponse(null, { status: 500 })));
    renderApp(<NotificationBell />);
    await userEvent.click(await screen.findByRole('button', { name: 'Notifications' }));
    expect(await screen.findByText('Could not load notifications.')).toBeInTheDocument();
    expect(screen.queryByText('Nothing new yet.')).not.toBeInTheDocument();
  });
});
