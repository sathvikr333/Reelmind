/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import * as pages from './lazyPages';

/** Every route of App.tsx as [path, page component]. */
const routes = [...readFileSync('src/App.tsx', 'utf8').matchAll(/<Route path="([^"*]+)" element=\{<(\w+Page)/g)].map(
  ([, path, name]) => [path, name] as const,
);
const all = pages as unknown as Record<string, { preload: () => Promise<void> }>;

beforeEach(() => {
  for (const [, name] of routes) vi.spyOn(all[name], 'preload').mockResolvedValue();
});

it.each(routes)('a link to /%s downloads %s and nothing else', (path, name) => {
  void pages.preloadPage(`/${path.replace(/\/:section\?/, '').replace(/:\w+/g, '7')}`);
  for (const [, other] of routes) expect(all[other].preload).toHaveBeenCalledTimes(other === name ? 1 : 0);
});

it('knows the routes, and ignores the home page and unknown addresses', () => {
  expect(routes.length).toBeGreaterThan(15);
  expect(pages.preloadPage('/')).toBeUndefined();
  expect(pages.preloadPage('/nope')).toBeUndefined();
});
