/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { lastTheme, rememberTheme, showTheme } from './theme';

const script = readFileSync('public/theme.js', 'utf8');
const tokens = readFileSync('src/styles/tokens.css', 'utf8');
const root = document.documentElement;
const bar = document.createElement('meta');
bar.name = 'theme-color';

const shown = () => ({ theme: root.dataset.theme, scheme: root.style.colorScheme, bar: bar.content });
const deviceIsLight = (light: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: light && query.includes('light') }));
// The file as the page runs it: a classic script, not a module.
const runScript = () => new Function(script)();

beforeEach(() => {
  document.head.append(bar);
  root.removeAttribute('data-theme');
});

describe('the script that runs before the first paint', () => {
  it.each([
    [null, true, 'dark'],
    ['dark', true, 'dark'],
    ['light', false, 'light'],
    ['system', true, 'light'],
    ['system', false, 'dark'],
    ['nonsense', true, 'dark'],
  ] as const)('remembered %s on a device that is light: %s -> %s, as the site itself does', (saved, light, expected) => {
    if (saved) localStorage.setItem('reelmind.theme', saved);
    deviceIsLight(light);
    runScript();
    const first = shown();
    expect(first.theme).toBe(expected);
    showTheme(expected);
    expect(shown()).toEqual(first);
  });

  it('without storage it shows the default', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    runScript();
    expect(shown().theme).toBe('dark');
  });

  it('is loaded by the page before the app, and not as a module', () => {
    const html = readFileSync('index.html', 'utf8');
    expect(html).toContain('<script src="/theme.js"></script>');
    expect(html.indexOf('/theme.js')).toBeLessThan(html.indexOf('main.tsx'));
  });
});

it('the browser’s bars have the page’s colour', () => {
  const pages = [...tokens.matchAll(/--c-bg: (#\w+)/g)].map((m) => m[1]);
  for (const [i, theme] of (['dark', 'light'] as const).entries()) {
    showTheme(theme);
    expect(bar.content).toBe(pages[i]);
  }
});

it('remembers only what it knows', () => {
  rememberTheme('system');
  expect(lastTheme()).toBe('system');
  localStorage.setItem('reelmind.theme', 'pink');
  expect(lastTheme()).toBe('dark');
});
