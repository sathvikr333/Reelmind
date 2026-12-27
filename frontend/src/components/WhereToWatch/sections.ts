/*
  Turns the API's five lists into the three sections the dialog shows. A
  platform that both rents and sells a film is one row with two tags.
*/
import type { Platform, WatchOptions } from '../../api/providers';

export interface Row extends Platform {
  tags: string[];
}

export interface Section {
  key: string;
  title: string;
  hint: string;
  rows: Row[];
}

/** One row per platform, in the order first seen. */
function merge(lists: [string, Platform[]][]): Row[] {
  const rows = new Map<number, Row>();
  for (const [tag, platforms] of lists) {
    for (const platform of platforms) {
      const row = rows.get(platform.id);
      if (row) row.tags.push(tag);
      else rows.set(platform.id, { ...platform, tags: [tag] });
    }
  }
  return [...rows.values()];
}

export function toSections(options: WatchOptions, preferredId: number | undefined): Section[] {
  const sections: Section[] = [
    {
      key: 'subscription',
      title: 'With a subscription',
      hint: 'Included if you already subscribe.',
      rows: merge([['Stream', options.stream]]),
    },
    {
      key: 'free',
      title: 'Free',
      hint: 'No subscription needed. Some have ads.',
      rows: merge([
        ['Free', options.free],
        ['Free with ads', options.ads],
      ]),
    },
    {
      key: 'paid',
      title: 'Rent or buy',
      hint: 'You pay for this film.',
      rows: merge([
        ['Rent', options.rent],
        ['Buy', options.buy],
      ]),
    },
  ];
  // sort() is stable, so everything except the preferred platform keeps its place.
  for (const section of sections) {
    section.rows.sort((a, b) => Number(b.id === preferredId) - Number(a.id === preferredId));
  }
  return sections.filter((section) => section.rows.length > 0);
}
