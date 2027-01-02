import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { endSession, startSession } from '../../api/client';
import { useToast, type ToastApi, type ToastOptions } from '../../context/toastContext';
import { Modal } from '../Modal/Modal';
import { ToastProvider } from './ToastProvider';

let toast: ToastApi;
function Page() {
  const api = useToast();
  useEffect(() => {
    toast = api;
  }, [api]);
  const [open, setOpen] = useState(false);
  return (
    <>
      <main id="main" tabIndex={-1}>
        <button type="button" onClick={() => setOpen(true)}>
          open dialog
        </button>
      </main>
      <Modal open={open} onClose={() => setOpen(false)} label="A dialog">
        <button type="button">inside</button>
      </Modal>
    </>
  );
}
const start = () => render(<ToastProvider><Page /></ToastProvider>);
const show = (options: Partial<ToastOptions> & { text: string }) => act(() => toast.show({ kind: 'success', ...options }));
const box = (text: string) => screen.getByText(text).closest('.toast') as HTMLElement;
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const gone = (text: string) => expect(screen.queryByText(text)).not.toBeInTheDocument();
const there = (text: string) => expect(screen.getByText(text)).toBeInTheDocument();

afterEach(() => {
  endSession();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('does nothing, harmlessly, outside a provider', () => {
  render(<Page />);
  expect(() => {
    toast.show({ kind: 'info', text: 'hello' });
    toast.dismiss(1);
  }).not.toThrow();
  gone('hello');
});

it('the live regions exist before there is anything to say', () => {
  start();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  expect(screen.getByRole('alert')).toBeEmptyDOMElement();
  show({ text: 'ok' });
  show({ kind: 'warning', text: 'careful' });
  show({ kind: 'error', text: 'broken' });
  expect(screen.getByRole('status')).toHaveTextContent('ok');
  expect(screen.getByRole('alert')).toHaveTextContent('careful');
  expect(screen.getByRole('alert')).toHaveTextContent('broken');
});

describe('which messages are on screen', () => {
  it('the same key, or the same kind and text, replaces', () => {
    start();
    show({ text: 'same' });
    show({ text: 'same' });
    expect(screen.getAllByText('same')).toHaveLength(1);
    show({ kind: 'info', text: 'same' });
    expect(screen.getAllByText('same')).toHaveLength(2);
    show({ key: 'film', text: 'removed' });
    show({ key: 'film', kind: 'error', text: 'failed' });
    gone('removed');
    there('failed');
  });

  it('three at most: the oldest leaves', () => {
    start();
    for (const text of ['one', 'two', 'three', 'four']) show({ text });
    gone('one');
    for (const text of ['two', 'three', 'four']) there(text);
  });

  it('a stale id closes nothing', () => {
    start();
    let old = 0;
    act(() => {
      old = toast.show({ kind: 'info', key: 'k', text: 'first' });
      toast.show({ kind: 'info', key: 'k', text: 'second' });
    });
    act(() => toast.dismiss(old));
    there('second');
  });
});

describe('how long they stay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('5 s, 10 s with an action, and an error until it is closed', () => {
    start();
    show({ text: 'plain' });
    show({ text: 'with undo', action: { label: 'Undo', run: () => {} } });
    show({ kind: 'error', text: 'broken' });
    pass(4_900);
    there('plain');
    pass(200);
    gone('plain');
    pass(4_800);
    there('with undo');
    pass(200);
    gone('with undo');
    pass(600_000);
    there('broken');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
    gone('broken');
  });

  it('a repeat starts the time again', () => {
    start();
    show({ text: 'again' });
    pass(4_000);
    show({ text: 'again' });
    pass(4_000);
    there('again');
    pass(1_100);
    gone('again');
  });

  it('waits while the mouse is on it, then goes on from there', () => {
    start();
    show({ text: 'hover' });
    pass(3_000);
    fireEvent.pointerEnter(box('hover'), { pointerType: 'mouse' });
    pass(60_000);
    there('hover');
    fireEvent.pointerLeave(box('hover'));
    pass(1_900);
    there('hover');
    pass(200);
    gone('hover');
  });

  it('waits while the keyboard is in it', () => {
    start();
    show({ text: 'focus', action: { label: 'Undo', run: () => {} } });
    act(() => screen.getByRole('button', { name: 'Undo' }).focus());
    pass(60_000);
    there('focus');
    act(() => screen.getByRole('button', { name: 'open dialog' }).focus());
    pass(10_000);
    gone('focus');
  });

  it('waits while the tab is hidden', () => {
    start();
    show({ text: 'tab' });
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    pass(60_000);
    there('tab');
    state.mockReturnValue('visible');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    pass(5_000);
    gone('tab');
  });
});

describe('the action', () => {
  it('runs once, however fast you press, and closes the message', () => {
    start();
    const run = vi.fn();
    show({ text: 'deleted', action: { label: 'Undo', run } });
    const undo = screen.getByRole('button', { name: 'Undo' });
    act(() => {
      undo.click();
      undo.click();
    });
    expect(run).toHaveBeenCalledTimes(1);
    gone('deleted');
  });

  it('says so when it throws', async () => {
    start();
    show({ text: 'deleted', action: { label: 'Undo', run: () => Promise.reject(new Error('x')) } });
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('That didn’t work. Please try again.')).toBeInTheDocument();
  });
});

describe('with the keyboard', () => {
  it('F8 goes to the messages; Escape closes one and goes back', async () => {
    start();
    show({ text: 'hello' });
    const opener = screen.getByRole('button', { name: 'open dialog' });
    opener.focus();
    await userEvent.keyboard('{F8}');
    expect(box('hello')).toContainElement(document.activeElement as HTMLElement);
    await userEvent.keyboard('{Escape}');
    gone('hello');
    expect(opener).toHaveFocus();
  });

  it('a message can be reached and closed while a dialog is open, which stays open', async () => {
    start();
    await userEvent.click(screen.getByRole('button', { name: 'open dialog' }));
    expect(document.body).toHaveAttribute('data-dialog-open');
    show({ text: 'hello', action: { label: 'Undo', run: () => {} } });
    const dialog = within(screen.getByRole('dialog'));
    dialog.getByRole('button', { name: 'inside' }).focus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Undo' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Dismiss message' })).toHaveFocus();
    await userEvent.tab();
    expect(dialog.getByRole('button', { name: 'Close' })).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Dismiss message' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    gone('hello');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(document.body).not.toHaveAttribute('data-dialog-open');
  });
});

it('another account never sees the previous one’s messages', () => {
  start();
  show({ text: 'for a guest' });
  show({ text: 'guest undo', action: { label: 'Undo', run: () => {} } });
  act(() => startSession('t', 1));
  there('for a guest');
  gone('guest undo');
  show({ kind: 'error', text: 'for one' });
  act(() => startSession('t2', 1)); // a renewed token is not another account
  there('for one');
  act(() => endSession());
  gone('for one');
  show({ text: 'You are signed out.' });
  there('You are signed out.');
});
