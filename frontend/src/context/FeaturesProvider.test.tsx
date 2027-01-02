import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from '../api/client';
import { AppShell } from '../components/AppShell/AppShell';
import { GroupsPage } from '../pages/GroupsPage';
import { renderApp } from '../test/render';
import { API, server } from '../test/server';

const features = (answer: object) => server.use(http.get(`${API}/features`, () => HttpResponse.json(answer)));
afterEach(() => endSession());

describe('features that can be switched off', () => {
  it('groups: no link to them, and a calm page at their address', async () => {
    features({ groups: false });
    const shell = renderApp(<AppShell />);
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Groups' })).not.toBeInTheDocument());
    expect(screen.getAllByRole('link', { name: /Watchlist/ }).length).toBeGreaterThan(0);
    shell.unmount();
    renderApp(<GroupsPage tab="mine" />);
    expect(await screen.findByText(/groups are switched off at the moment/i)).toBeInTheDocument();
  });

  it('everything counts as on when the server can’t say', async () => {
    let asked = 0;
    server.use(http.get(`${API}/features`, () => (asked++, new HttpResponse(null, { status: 500 }))));
    renderApp(<AppShell />);
    await waitFor(() => expect(asked).toBe(1));
    expect(screen.getAllByRole('link', { name: 'Groups' }).length).toBeGreaterThan(0);
  });

  it('is asked once, however many ask', async () => {
    let asked = 0;
    server.use(http.get(`${API}/features`, () => (asked++, HttpResponse.json({ environment: 'staging' }))));
    renderApp(<GroupsPage tab="mine" />);
    expect(await screen.findByText('Test site: nothing here is real')).toBeInTheDocument();
    expect(asked).toBe(1);
  });

  it('the real site has no ribbon', async () => {
    features({ environment: 'production', groups: false });
    renderApp(<GroupsPage tab="mine" />);
    await screen.findByText(/switched off/i);
    expect(screen.queryByText(/test site/i)).not.toBeInTheDocument();
  });
});
