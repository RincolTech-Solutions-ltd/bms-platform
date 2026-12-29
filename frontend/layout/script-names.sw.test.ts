import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DIST } from './sw-shop';

// Issue #1747: a content blocker refuses a file by its name, before the service worker is asked. The words stand here once more, apart from
// vite.config.ts, so that taking them out there fails.
const WORDS = ['analytic', 'advert', 'banner', 'beacon', 'metric', 'pixel', 'popup', 'promo', 'sponsor', 'telemetry', 'track'];

it('no file of the real build has a name that a blocker looks for', () => {
  const names = readdirSync(join(DIST, 'assets'));
  expect(names.length).toBeGreaterThan(100);
  // Without the hash, which holds any letters.
  const bad = names.filter((name) => {
    const own = name.toLowerCase().replace(/-[\w-]{8}(\.\w+)$/, '$1');
    return WORDS.some((word) => own.includes(word)) || /(^|[-_.])ads?([-_.]|$)/.test(own);
  });
  expect(bad).toEqual([]);
});
