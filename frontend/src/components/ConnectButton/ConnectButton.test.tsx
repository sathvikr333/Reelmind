import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import type { Relationship } from '../../types/social';
import { API, server } from '../../test/server';
import { ConnectButton } from './ConnectButton';

const answers = (relationship: Relationship) => () => HttpResponse.json({ relationship });
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));

describe('connect button', () => {
  it('connect, then withdraw, then connect again', async () => {
    server.use(
      http.put(`${API}/me/connections/zed`, answers('requested')),
      http.delete(`${API}/me/connections/zed`, answers('none')),
    );
    const changed = vi.fn();
    render(<ConnectButton username="zed" relationship="none" onChange={changed} />);
    await press('Connect with @zed');
    expect(await screen.findByText('Requested')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Withdraw request to @zed' })).toHaveFocus();
    await press('Withdraw request to @zed');
    expect(await screen.findByRole('button', { name: 'Connect with @zed' })).toHaveFocus();
    expect(changed.mock.calls).toEqual([['requested'], ['none']]);
  });

  it('accepts or declines a request', async () => {
    server.use(http.post(`${API}/me/connections/zed/accept`, answers('connected')));
    render(<ConnectButton username="zed" relationship="wants_to_connect" />);
    expect(screen.getByRole('button', { name: 'Decline request from @zed' })).toBeInTheDocument();
    await press('Accept request from @zed');
    expect(await screen.findByText('Connected')).toBeInTheDocument();
  });

  it('asks before disconnecting', async () => {
    let deleted = 0;
    server.use(
      http.delete(`${API}/me/connections/zed`, () => {
        deleted++;
        return answers('none')();
      }),
    );
    render(<ConnectButton username="zed" relationship="connected" />);
    await press('Disconnect from @zed');
    expect(deleted).toBe(0);
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByRole('button', { name: 'Connect with @zed' })).toBeInTheDocument();
    expect(deleted).toBe(1);
  });

  it('shows the server’s reason for a refusal', async () => {
    server.use(
      http.put(`${API}/me/connections/zed`, () =>
        HttpResponse.json({ detail: "You can't send this person a request.", code: 'cannot_request' }, { status: 403 }),
      ),
    );
    render(<ConnectButton username="zed" relationship="none" />);
    await press('Connect with @zed');
    expect(await screen.findByRole('alert')).toHaveTextContent("You can't send this person a request.");
    expect(screen.getByRole('button', { name: 'Connect with @zed' })).not.toHaveAttribute('aria-disabled');
  });

  it('labels its buttons with the name it is given', () => {
    const view = render(<ConnectButton username="zed" name="Zed Zulu" relationship="wants_to_connect" />);
    expect(screen.getByRole('button', { name: 'Accept request from Zed Zulu' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Decline request from Zed Zulu' })).toBeInTheDocument();
    view.rerender(<ConnectButton username="zed" name="Zed Zulu" relationship="connected" />);
    expect(screen.getByRole('button', { name: 'Disconnect from Zed Zulu' })).toBeInTheDocument();
  });

  it('offers nothing when you may not ask, or it is you', () => {
    const view = render(<ConnectButton username="zed" relationship="none" canConnect={false} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    view.rerender(<ConnectButton username="zed" relationship="self" />);
    expect(view.container).toBeEmptyDOMElement();
  });
});
