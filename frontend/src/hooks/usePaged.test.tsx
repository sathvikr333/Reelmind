import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Page } from '../types/user';
import { usePaged } from './usePaged';

describe('usePaged', () => {
  it('drops the later pages when a list is opened again, so nothing shows twice', async () => {
    let opened = 0;
    // The second time "a" is opened, one row has moved up to the first page.
    const load = (cursor?: string | null): Promise<Page<number>> => {
      if (cursor) return Promise.resolve({ items: [3, 4], nextCursor: null });
      opened++;
      return Promise.resolve({ items: opened === 3 ? [2, 3] : [1, 2], nextCursor: 'next' });
    };
    const { result, rerender } = renderHook(({ q }) => usePaged(load, q), { initialProps: { q: 'a' } });
    await waitFor(() => expect(result.current.items).toEqual([1, 2]));
    await act(() => result.current.loadMore());
    expect(result.current.items).toEqual([1, 2, 3, 4]);
    rerender({ q: 'ab' });
    await waitFor(() => expect(result.current.status).toBe('success'));
    rerender({ q: 'a' });
    await waitFor(() => expect(result.current.items).toEqual([2, 3]));
    expect(result.current.next).toBe('next');
  });
});
