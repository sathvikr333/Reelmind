import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Suspense, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ToastContext } from '../context/toastContext';
import { lazyDialog, lazyPage } from './lazy';
import * as staleChunks from './staleChunks';

const Film = ({ id }: { id: number }) => <p>film {id}</p>;

describe('lazyPage', () => {
  it('shows the fallback while its code is downloading', async () => {
    const Page = lazyPage(async () => Film);
    render(<Suspense fallback="waiting"><Page id={7} /></Suspense>);
    expect(screen.getByText('waiting')).toBeInTheDocument();
    expect(await screen.findByText('film 7')).toBeInTheDocument();
  });

  it('is there at once when it was preloaded, and downloads once', async () => {
    const load = vi.fn(async () => Film);
    const Page = lazyPage(load);
    await Page.preload();
    await Page.preload();
    render(<Suspense fallback="waiting"><Page id={7} /></Suspense>);
    expect(screen.getByText('film 7')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a failed preload is silent and tried again', async () => {
    const reload = vi.spyOn(staleChunks, 'handleStaleChunk').mockImplementation(() => {});
    const load = vi.fn(async () => Film).mockRejectedValueOnce(new Error('offline'));
    const Page = lazyPage(load);
    await Page.preload();
    expect(reload).not.toHaveBeenCalled();
    render(<Suspense fallback="waiting"><Page id={7} /></Suspense>);
    expect(await screen.findByText('film 7')).toBeInTheDocument();
  });
});

describe('lazyDialog', () => {
  const Box = ({ open }: { open: boolean; onClose: () => void }) => <p>box {open ? 'open' : 'closed'}</p>;

  function Opener({ dialog: Dialog }: { dialog: React.ComponentType<{ open: boolean; onClose: () => void }> }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen((o) => !o)}>{open ? 'close' : 'open'}</button>
        <Dialog open={open} onClose={() => setOpen(false)} />
      </>
    );
  }

  it('downloads on the first opening and stays, to animate its closing', async () => {
    const load = vi.fn(async () => Box);
    render(<Opener dialog={lazyDialog(load, (p) => p.open)} />);
    expect(load).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    expect(await screen.findByText('box open')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'close' }));
    expect(screen.getByText('box closed')).toBeInTheDocument();
  });

  it('when the download fails it says so, closes, and can be tried again', async () => {
    vi.spyOn(staleChunks, 'handleStaleChunk').mockImplementation(() => {});
    const show = vi.fn();
    const load = vi.fn(async () => Box).mockRejectedValueOnce(new Error('offline'));
    render(
      <ToastContext value={{ show, dismiss: () => {} }}>
        <Opener dialog={lazyDialog(load, (p) => p.open)} />
      </ToastContext>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    await waitFor(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' })));
    await userEvent.click(await screen.findByRole('button', { name: 'open' }));
    expect(await screen.findByText('box open')).toBeInTheDocument();
  });
});

it('code fetched ahead never reloads the page; code that is needed does', async () => {
  vi.stubGlobal('navigator', { onLine: true });
  sessionStorage.clear();
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('stop here'); // handleStaleChunk got this far: it would reload
  });
  let fail!: () => void;
  const fetching = staleChunks.fetchAhead(() => new Promise((_, reject) => (fail = () => reject(new Error()))));
  staleChunks.onPreloadError();
  expect(setItem).not.toHaveBeenCalled();
  await act(async () => {
    fail();
    await fetching;
  });
  staleChunks.onPreloadError();
  expect(setItem).toHaveBeenCalled();
});
