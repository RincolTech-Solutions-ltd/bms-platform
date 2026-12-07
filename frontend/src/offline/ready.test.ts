import { describe, expect, it } from 'vitest';
import { offlineReadiness, readyWords } from './ready';

// Ready for offline (issue #1053, ADR-150, NFR-OFF-01): the line on More reads the same caches a cold start with no network
// would, so it says no once the phone cleared them, or while the build now precached is not fully saved yet.

type Entries = Record<string, Record<string, unknown>>;

/** A CacheStorage holding JSON bodies; a query on a key (workbox's revision) is ignored, as the real lookups ask. */
function fakeCaches(entries: Entries): CacheStorage {
  const bare = (path: string) => path.split('?')[0];
  const cache = (name: string) => ({
    match: async (path: string) => {
      const hit = Object.entries(entries[name] ?? {}).find(([key]) => bare(key) === bare(path));
      return hit ? new Response(JSON.stringify(hit[1])) : undefined;
    },
  });
  return {
    keys: async () => Object.keys(entries),
    open: async (name: string) => cache(name),
    match: async (path: string, options?: MultiCacheQueryOptions) => {
      for (const name of options?.cacheName ? [options.cacheName] : Object.keys(entries)) {
        const hit = await cache(name).match(path);
        if (hit) return hit;
      }
      return undefined;
    },
  } as unknown as CacheStorage;
}

const PRECACHE = 'workbox-precache-v2-http://shop1053.localhost/';
const saved = (build: string, extra: Entries = {}): Entries => ({
  [PRECACHE]: {
    '/index.html?__WB_REVISION__=abc': '<html>',
    '/offline-files.json?__WB_REVISION__=def': { build: 'b2', required: ['assets/sale-1.js', 'assets/sale-1.css'] },
  },
  'bms-assets': { '/assets/sale-1.js': 'js', '/assets/sale-1.css': 'css' },
  'bms-offline-status': { '/__bms-offline-ready': { build, savedAt: '2026-12-07T11:05:00Z' } },
  ...extra,
});

describe('ready for offline (NFR-OFF-01, issue #1053)', () => {
  it('is yes, with the time, once the shell is precached and every script and style of its build is saved', async () => {
    expect(await offlineReadiness(fakeCaches(saved('b2')), true)).toEqual({ ready: true, savedAt: '2026-12-07T11:05:00Z' });
  });

  it('is no while the build now precached is not the one marked saved (a deploy since)', async () => {
    expect((await offlineReadiness(fakeCaches(saved('b1')), true)).ready).toBe(false);
  });

  it('is no when a script of the build is missing', async () => {
    expect((await offlineReadiness(fakeCaches(saved('b2', { 'bms-assets': { '/assets/sale-1.js': 'js' } })), true)).ready).toBe(false);
  });

  it('is no once the phone cleared the caches, the worker still registered', async () => {
    expect((await offlineReadiness(fakeCaches({}), true)).ready).toBe(false);
  });

  it('is never yes in a browser with no service worker', async () => {
    expect(await offlineReadiness(fakeCaches(saved('b2')), false)).toEqual({ ready: false, unsupported: true });
  });

  it('says yes or no in one plain line', () => {
    const now = Date.parse('2026-12-07T15:00:00Z');
    expect(readyWords({ ready: true, savedAt: '2026-12-07T11:05:00Z' }, now, true, 'Africa/Kampala')).toBe('Ready for offline: yes, saved today at 14:05.');
    expect(readyWords({ ready: true, savedAt: '2026-12-05T11:05:00Z' }, now, false, 'Africa/Kampala')).toBe('Ready for offline: yes, saved 5 Dec at 14:05.');
    expect(readyWords({ ready: false }, now, true)).toBe('Ready for offline: no. The app is saving itself on this phone now; keep it open with the internet on.');
    expect(readyWords({ ready: false }, now, false)).toBe('Ready for offline: no. Open the app once with the internet on to save it on this phone.');
    expect(readyWords(null, now, true)).toBe('Ready for offline: checking.');
  });
});
