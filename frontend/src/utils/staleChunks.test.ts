import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import vercel from '../../vercel.json?raw';
import { handleStaleChunk, RELOAD_WINDOW_MS } from './staleChunks';

describe('a page chunk that is gone after a deploy', () => {
  const reload = vi.fn();
  beforeEach(() => {
    sessionStorage.clear();
    reload.mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reloads once, and not again within the window', () => {
    handleStaleChunk(reload, 1_000);
    handleStaleChunk(reload, 2_000);
    handleStaleChunk(reload, RELOAD_WINDOW_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('may reload again for a later deploy', () => {
    handleStaleChunk(reload, 1_000);
    handleStaleChunk(reload, 1_001 + RELOAD_WINDOW_MS);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('never reloads when it can’t remember having done so', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(() => handleStaleChunk(reload, 1_000)).not.toThrow();
    expect(reload).not.toHaveBeenCalled();
  });

  it('never reloads while offline: the page on screen would be lost', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    handleStaleChunk(reload, 1_000);
    expect(reload).not.toHaveBeenCalled();
  });

  it('the host answers 404 for a missing asset instead of the home page', () => {
    const { rewrites } = JSON.parse(vercel) as { rewrites: { source: string; destination: string }[] };
    const page = new RegExp(`^${rewrites.find((r) => r.destination === '/index.html')!.source}$`);
    expect(page.test('/assets/old-abc.js')).toBe(false);
    expect(page.test('/api/movies')).toBe(false);
    for (const path of ['/', '/movie/5', '/u/assets', '/assetsx']) expect(page.test(path), path).toBe(true);
  });
});
