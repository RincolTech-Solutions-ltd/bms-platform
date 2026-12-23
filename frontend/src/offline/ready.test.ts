import { describe, expect, it } from 'vitest';
import { readyWords } from './ready';
import { offlineReadiness } from './readiness';

// Ready for offline (issue #1053, ADR-150, NFR-OFF-01): the line on More reads the same caches a cold start with no network
// would, so it says no once the phone cleared them, or while the build now precached is not fully saved yet.

type Entries = Record<string, Record<string, unknown>>;

/** A CacheStorage holding JSON bodies, matched by exact key, as the real lookups of the build's own cache ask. */
function fakeCaches(entries: Entries): CacheStorage {
  const cache = (name: string) => ({
    match: async (path: string) => (path in (entries[name] ?? {}) ? new Response(JSON.stringify(entries[name]?.[path])) : undefined),
  });
  return {
    keys: async () => Object.keys(entries),
    has: async (name: string) => name in entries,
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

const saved = (active: string, marked: string, files: Record<string, unknown> = { '/assets/sale-1.js': 'js', '/assets/sale-1.css': 'css', '/assets/index-1.js': 'js' }): Entries => ({
  'bms-assets-b2': {
    '/index.html': '<html>',
    '/offline-files.json': { build: 'b2', shell: ['index.html', 'assets/index-1.js'], required: ['assets/sale-1.js', 'assets/sale-1.css'] },
    ...files,
  },
  'bms-offline-status': { '/__bms-offline-active': { build: active }, '/__bms-offline-ready': { build: marked, savedAt: '2026-12-07T11:05:00Z' } },
});

describe('ready for offline (NFR-OFF-01, issue #1053)', () => {
  it('is yes, with the time, once the active build is marked saved and its own cache holds its page, list and every script', async () => {
    expect(await offlineReadiness(fakeCaches(saved('b2', 'b2')), true)).toEqual({ ready: true, savedAt: '2026-12-07T11:05:00Z', build: 'b2' });
  });

  it('is no while the active build is not the one marked saved (a deploy since)', async () => {
    expect((await offlineReadiness(fakeCaches(saved('b2', 'b1')), true)).ready).toBe(false);
  });

  it('is no when a script of the build, or of its shell, is missing', async () => {
    expect((await offlineReadiness(fakeCaches(saved('b2', 'b2', { '/assets/sale-1.js': 'js', '/assets/index-1.js': 'js' })), true)).ready).toBe(false);
    expect((await offlineReadiness(fakeCaches(saved('b2', 'b2', { '/assets/sale-1.js': 'js', '/assets/sale-1.css': 'css' })), true)).ready).toBe(false);
  });

  it('is no once the phone cleared the caches, the worker still registered', async () => {
    expect((await offlineReadiness(fakeCaches({}), true)).ready).toBe(false);
  });

  it('is never yes in a browser with no service worker', async () => {
    expect(await offlineReadiness(fakeCaches(saved('b2', 'b2')), false)).toEqual({ ready: false, unsupported: true });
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
