import { useState } from 'react';
import type { Page } from '../types/user';
import { useAsync } from './useAsync';

/** A cursor-paged list: first page from useAsync, later pages appended by "Show more". */
export function usePaged<T>(load: (cursor?: string | null) => Promise<Page<T>>, key: string) {
  const first = useAsync(() => load(), [key]);
  // Later pages belong to one particular first page. When that is fetched
  // again (another key, or reload) they are out of date, so they are dropped.
  const [more, setMore] = useState<{ first: Page<T>; items: T[]; next: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const start = first.status === 'success' ? first.data : null;
  const extra = start && more?.first === start ? more : null;
  const items = start ? [...start.items, ...(extra?.items ?? [])] : [];
  const next = extra ? extra.next : (start?.nextCursor ?? null);

  async function loadMore() {
    if (!start || !next || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const page = await load(next);
      setMore({ first: start, items: [...(extra?.items ?? []), ...page.items], next: page.nextCursor });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  return { status: first.status, items, next, loading, failed, loadMore, reload: first.reload };
}
