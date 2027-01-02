import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { endSession } from '../api/client';
import { ThemeToggle } from '../components/Sidebar/ThemeToggle';
import { PreferenceSettings } from '../components/Settings/PreferenceSettings';
import { deferred, settingsDto } from '../test/fixtures';
import { signedIn } from '../test/render';
import { API, server } from '../test/server';
import { useAuth } from './authContext';
import { AuthProvider } from './AuthProvider';
import { PreferencesProvider } from './PreferencesProvider';

const root = document.documentElement;
/** Every theme that was on the screen, in order. */
let seen: (string | null)[] = [];
let observer: MutationObserver;

function SignOut() {
  const { user, signOut } = useAuth();
  return user && <button onClick={signOut}>sign out</button>;
}

const start = (settings = false) =>
  render(
    <MemoryRouter>
      <AuthProvider>
        <PreferencesProvider>
          <ThemeToggle />
          <SignOut />
          {settings && <PreferenceSettings />}
        </PreferencesProvider>
      </AuthProvider>
    </MemoryRouter>,
  );

beforeEach(() => {
  seen = [];
  observer = new MutationObserver(() => seen.push(root.getAttribute('data-theme')));
  observer.observe(root, { attributeFilter: ['data-theme'] });
  server.use(
    http.get(`${API}/genres`, () => HttpResponse.json([])),
    http.post(`${API}/auth/logout`, () => new HttpResponse(null, { status: 204 })),
  );
});
afterEach(() => {
  observer.disconnect();
  endSession();
  root.removeAttribute('data-theme');
});

it('a guest switches it, and it is still there after a reload', async () => {
  const page = start();
  expect(root).toHaveAttribute('data-theme', 'dark');
  await userEvent.click(screen.getByRole('button', { name: 'Light theme' }));
  expect(root).toHaveAttribute('data-theme', 'light');
  page.unmount();
  start();
  expect(root).toHaveAttribute('data-theme', 'light');
  expect(screen.getByRole('button', { name: 'Dark theme' })).toBeInTheDocument();
});

it('a member’s last theme stays on while theirs is loading, and after signing out', async () => {
  localStorage.setItem('reelmind.theme', 'light');
  signedIn();
  const answer = deferred();
  server.use(
    http.get(`${API}/me/settings`, async () => {
      await answer.promise;
      return HttpResponse.json(settingsDto({ theme: 'light' }));
    }),
  );
  start();
  await screen.findByText('sign out');
  answer.resolve();
  await act(async () => new Promise((r) => setTimeout(r, 50)));
  await userEvent.click(screen.getByText('sign out'));
  await waitFor(() => expect(screen.queryByText('sign out')).toBeNull());
  expect(new Set(seen)).toEqual(new Set(['light']));
});

it('what the last person here used is not saved into the next account', async () => {
  localStorage.setItem('reelmind.theme', 'light');
  signedIn();
  const sent: unknown[] = [];
  server.use(
    http.get(`${API}/me/settings`, () => HttpResponse.json(settingsDto({ theme: 'dark' }))),
    http.patch(`${API}/me/settings/preferences`, async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(settingsDto().preferences);
    }),
  );
  start();
  await waitFor(() => expect(root).toHaveAttribute('data-theme', 'dark'));
  expect(sent).toEqual([]);
});

it('a guest’s own choice moves into the account', async () => {
  localStorage.setItem('reelmind.theme', 'light');
  localStorage.setItem('reelmind.preferences', JSON.stringify({ theme: 'light' }));
  signedIn();
  const sent: unknown[] = [];
  server.use(
    http.get(`${API}/me/settings`, () => HttpResponse.json(settingsDto({ theme: 'dark' }))),
    http.patch(`${API}/me/settings/preferences`, async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(settingsDto({ theme: 'light' }).preferences);
    }),
  );
  start();
  await waitFor(() => expect(sent).toEqual([{ theme: 'light' }]));
  await act(async () => new Promise((r) => setTimeout(r, 50)));
  expect(new Set(seen)).toEqual(new Set(['light']));
});

it('"Match my device" follows the device while the page is open', async () => {
  let light = false;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return light && query.includes('light');
    },
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  }));
  start(true);
  await userEvent.click(screen.getByRole('radio', { name: 'Match my device' }));
  expect(root).toHaveAttribute('data-theme', 'dark');
  act(() => {
    light = true;
    listeners.forEach((fn) => fn());
  });
  expect(root).toHaveAttribute('data-theme', 'light');
  expect(localStorage.getItem('reelmind.theme')).toBe('system');
});

it('a choice the server refuses is taken back', async () => {
  signedIn();
  server.use(http.patch(`${API}/me/settings/preferences`, () => new HttpResponse(null, { status: 500 })));
  start(true);
  await userEvent.click(await screen.findByRole('radio', { name: 'Light' }));
  await waitFor(() => expect(seen).toContain('light'));
  await waitFor(() => expect(root).toHaveAttribute('data-theme', 'dark'));
});

it('answers every press at once, saves in order, and falls back to what was last saved', async () => {
  signedIn();
  const first = deferred();
  const asked: string[] = [];
  server.use(
    http.patch(`${API}/me/settings/preferences`, async ({ request }) => {
      const { theme } = (await request.json()) as { theme: string };
      asked.push(theme);
      if (asked.length === 1) await first.promise;
      return asked.length < 3 ? HttpResponse.json(settingsDto({ theme }).preferences) : new HttpResponse(null, { status: 500 });
    }),
  );
  start(true);
  const light = await screen.findByRole('radio', { name: 'Light' });
  await userEvent.click(light);
  await userEvent.click(screen.getByRole('button', { name: 'Dark theme' })); // the other place to change it
  expect(root).toHaveAttribute('data-theme', 'dark'); // while the first is still being saved
  await userEvent.click(light);
  await userEvent.click(screen.getByRole('button', { name: 'Dark theme' }));
  expect(asked).toEqual(['light']);
  first.resolve();
  await waitFor(() => expect(asked.slice(1)).toContain('dark'));
  await userEvent.click(light);
  await waitFor(() => expect(asked.at(-1)).toBe('light'));
  await waitFor(() => expect(root).toHaveAttribute('data-theme', 'dark')); // refused: what was saved last
});

it('works when the browser refuses to store anything', async () => {
  const refuse = () => {
    throw new DOMException('denied', 'SecurityError');
  };
  for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
    vi.spyOn(Storage.prototype, method).mockImplementation(refuse);
  }
  start();
  await userEvent.click(screen.getByRole('button', { name: 'Light theme' }));
  expect(root).toHaveAttribute('data-theme', 'light');
});
