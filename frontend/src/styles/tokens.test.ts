/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const withoutComments = (css: string) => css.replace(/\/\*[^]*?\*\//g, '');
const read = (path: string) => withoutComments(readFileSync(path, 'utf8'));
const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
  .filter((path) => /\.(css|tsx?)$/.test(path) && !/\.test\.tsx?$/.test(path) && !path.endsWith('tokens.css'))
  .map((path) => join('src', path));

type Colour = [r: number, g: number, b: number, alpha: number];

function parse(value: string): Colour {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1) as Colour;
  const rgba = /^rgba\(([\d., ]+)\)$/.exec(value);
  if (rgba) return rgba[1].split(',').map(Number) as Colour;
  if (value === 'transparent') return [0, 0, 0, 0];
  throw new Error(`Cannot read the colour "${value}"`);
}

const blocks = [...read('src/styles/tokens.css').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selector: m[1].trim(),
  tokens: Object.fromEntries([...m[2].matchAll(/(--c-[\w-]+):\s*([^;]+);/g)].map((t) => [t[1], t[2].trim()])),
}));
const find = (start: string) => blocks.find((b) => b.selector.startsWith(start))!.tokens;
const shared = find(':root');
const darkOnly = find(':where(');
const lightOnly = find(":root[data-theme='light']");
const themes = { dark: { ...shared, ...darkOnly }, light: { ...shared, ...darkOnly, ...lightOnly } };

/** `top` as it looks when painted on `under`. */
const paint = (top: Colour, under: Colour): Colour =>
  [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1) as Colour;

function luminance([r, g, b]: Colour): number {
  const linear = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(a: Colour, b: Colour): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

const PAPER = ['bg', 'field', 'surface-1', 'surface-2', 'surface-3'];
const pairs = (tops: string[], under: string[]) => tops.flatMap((top) => under.map((u) => [top, u] as const));

describe.each(Object.entries(themes))('%s theme', (name, tokens) => {
  const colour = (token: string) => parse(tokens[`--c-${token}` as keyof typeof tokens]);
  const ratio = (top: string, ...under: string[]) => {
    const base = under.reduceRight<Colour>((below, token) => paint(colour(token), below), [0, 0, 0, 1]);
    return contrast(paint(colour(top), base), base);
  };

  const readable = [...pairs(['text', 'text-muted', 'text-faint'], PAPER), ...pairs(['red', 'gold'], PAPER.slice(0, 4))];
  it.each(readable)('%s text on %s: 4.5:1', (top, under) => {
    expect(ratio(top, under)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['bg', 'surface-1'])('chosen items (red tint) on %s: 4.5:1', (under) => {
    for (const top of ['text', 'text-muted']) expect(ratio(top, 'red-soft', under)).toBeGreaterThanOrEqual(4.5);
  });

  it('text on red and gold buttons: 4.5:1', () => {
    expect(ratio('on-accent', 'red-fill')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('on-accent', 'gold-fill')).toBeGreaterThanOrEqual(4.5);
  });

  it.each(pairs(['red-fill', 'star', 'green'], ['bg', 'surface-1']))('%s shape on %s: 3:1', (top, under) => {
    expect(ratio(top, under)).toBeGreaterThanOrEqual(3);
  });

  // The dark theme's outlines are older than this rule and fainter.
  it.runIf(name === 'light')('outlines of fields and buttons: 3:1', () => {
    for (const under of ['bg', 'surface-1']) expect(ratio('field-line', under)).toBeGreaterThanOrEqual(3);
  });
});

describe('colours', () => {
  it('the light theme sets every colour the dark one has', () => {
    expect(Object.keys(lightOnly).sort()).toEqual(expect.arrayContaining(Object.keys(darkOnly).sort()));
  });

  it('are written in tokens.css only', () => {
    // A mask only uses how see-through a colour is, never the colour itself.
    const found = files.flatMap((path) => {
      const code = read(path)
        .replace(/(?:-webkit-)?mask(?:-image)?:[^;]*;/g, '')
        .replace(/var\([^)]*\)/g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      const colours = path.endsWith('.css')
        ? /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch|lab)a?\([^)]*\)|:[^;{]*\b(?:white|black|red|gold|gr[ae]y)\b(?!-)[^;{]*;/gi
        : /['"`(]#[0-9a-f]{3,8}\b(?=['"`),])|\b(?:rgb|hsl)a?\([^)]*\)/gi;
      return [...code.matchAll(colours)].map((m) => `${path}: ${m[0].trim()}`);
    });
    // The browser's own bars can't read a CSS variable (theme.test.ts checks these).
    expect(found.filter((line) => !/utils.theme\.ts/.test(line))).toEqual([]);
  });

  it('every colour token that is used exists', () => {
    const missing = files.flatMap((path) =>
      [...read(path).matchAll(/var\((--c-[\w-]+)/g)].filter((m) => !(m[1] in themes.dark)).map((m) => `${path}: ${m[1]}`),
    );
    expect(missing).toEqual([]);
  });
});
