import { describe, expect, it } from 'vitest';

/*
  CSS has no private names: a page's stylesheet stays loaded after you leave
  it. Two files styling the same class is how the actor page broke, and only
  for people who had opened Connections first. This reads every stylesheet
  and fails when a plain ".name { }" rule lives in two of them.
*/
// global.css is left out: it is always loaded first, and adjusts other
// files' classes on purpose (bigger targets for fingers).
const files = import.meta.glob(['../**/*.css', '!./global.css'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/** Classes that are a rule's whole selector: `.person`, not `.card .person`. */
function ownClasses(css: string): Set<string> {
  const found = new Set<string>();
  for (const [, selectors] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)) {
    for (const selector of selectors.split(',')) {
      const name = /^\s*\.([\w-]+)\s*$/.exec(selector)?.[1];
      if (name) found.add(name);
    }
  }
  return found;
}

describe('stylesheets', () => {
  it('never style the same class in two files', () => {
    const owners = new Map<string, string[]>();
    for (const [file, css] of Object.entries(files)) {
      for (const name of ownClasses(css)) owners.set(name, [...(owners.get(name) ?? []), file]);
    }
    expect(owners.size).toBeGreaterThan(300); // the files were really read
    expect([...owners].filter(([, where]) => where.length > 1)).toEqual([]);
  });
});
