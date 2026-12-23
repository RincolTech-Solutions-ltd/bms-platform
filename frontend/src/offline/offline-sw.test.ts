import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

// The worker's own file (public/offline-sw.js) run as it is, with a cache storage and a server of the test's own (ADR-150, issue #1433).
// A release taken back is an update like any other to a phone: the build before it installs, takes over and opens. Builds are invented.

const FIRST = '0000000000000001';
const WITHDRAWN = '0000000000000002';
const CONFIG = '/app-config.json';
const page = (build: string) => `<meta name="bms-build" content="${build}" />`;

function phone() {
  const kept = new Map<string, Map<string, Response>>();
  const pathOf = (r: string | { url: string }) => new URL(typeof r === 'string' ? r : r.url, 'http://shop').pathname;
  const open = async (name: string) => {
    const files = kept.get(name) ?? new Map<string, Response>();
    kept.set(name, files);
    return { match: async (r: string) => files.get(pathOf(r))?.clone(), put: async (r: string, v: Response) => void files.set(pathOf(r), v) };
  };
  const caches = {
    open,
    keys: async () => [...kept.keys()],
    delete: async (name: string) => kept.delete(name),
    match: async (r: string) => [...kept.values()].map((files) => files.get(pathOf(r))).find(Boolean)?.clone(),
  };
  let served = FIRST;
  let off = false;
  const basic = (x: Response): Response => {
    const clone = x.clone.bind(x);
    return Object.defineProperties(x, { type: { value: 'basic' }, clone: { value: () => basic(clone()) } });
  };
  const fetch = async (r: string | { url: string }) => {
    const path = pathOf(r);
    if (off) return basic(new Response('<title>Error 1033</title>', { status: 530, headers: { 'Content-Type': 'text/html' } }));
    if (path === CONFIG) return basic(new Response('{"platformHost":"shop"}', { headers: { 'Content-Type': 'application/json' } }));
    if (path === '/index.html') return basic(new Response(page(served), { headers: { 'Content-Type': 'text/html' } }));
    if (path === '/offline-files.json') return basic(new Response(JSON.stringify({ build: served, shell: [`assets/a-${served}.js`], required: [], optional: [] }), { headers: { 'Content-Type': 'application/json' } }));
    return basic(path.includes(served) ? new Response('file', { headers: { 'Content-Type': 'text/javascript' } }) : new Response('', { status: 404 }));
  };
  let active = false;
  /** The server's build installs as a new worker and takes over, as the browser does on the next check. */
  const update = async (build: string) => {
    served = build;
    const on = new Map<string, (event: Record<string, unknown>) => void>();
    const self = {
      BMS_BUILD: build, location: { origin: 'http://shop', host: 'shop' }, clients: { matchAll: async () => [] },
      registration: { active: active ? {} : null, update: async () => undefined }, addEventListener: (t: string, h: (event: Record<string, unknown>) => void) => void on.set(t, h),
    };
    runInNewContext(readFileSync(fileURLToPath(new URL('../../public/offline-sw.js', import.meta.url)), 'utf8'), { self, caches, fetch, URL, Response, TypeError, setTimeout, clearTimeout, Date, console });
    const waits: Promise<unknown>[] = [];
    const waitUntil = (p: Promise<unknown>) => void waits.push(p);
    on.get('install')?.({ waitUntil });
    await Promise.all(waits);
    active = true;
    on.get('message')?.({ data: { type: 'BMS_SAVE_FOR_OFFLINE' }, waitUntil });
    await Promise.all(waits);
    return async (url: string, mode = 'navigate') => {
      let answer: Promise<Response> | undefined;
      on.get('fetch')?.({ request: { method: 'GET', mode, url }, respondWith: (r: Promise<Response>) => (answer = r), stopImmediatePropagation: () => undefined, waitUntil });
      return (await (await answer)?.text()) ?? '';
    };
  };
  return { update, kept, serverOff: () => (off = true) };
}

describe('a release that is taken back (issue #1433)', () => {
  it('the build before it installs again and is what every open gets, saved whole', async () => {
    const { update, kept } = phone();
    expect(await (await update(FIRST))('http://shop/staff')).toContain(FIRST);
    expect(await (await update(WITHDRAWN))('http://shop/staff')).toContain(WITHDRAWN);
    const open = await update(FIRST);
    for (const path of ['/staff', '/staff/retail/sale', '/']) expect(await open(`http://shop${path}`)).toContain(FIRST);
    expect([...(kept.get(`bms-assets-${FIRST}`)?.keys() ?? [])]).toContain(`/assets/a-${FIRST}.js`);
    expect(await kept.get('bms-offline-status')?.get('/__bms-offline-ready')?.clone().json()).toMatchObject({ build: FIRST });
  });
});

describe('the server is off and Cloudflare answers for it (ADR-222)', () => {
  it('opens the saved app with its kept host configuration, and says so plainly once the files are gone', async () => {
    const { update, kept, serverOff } = phone();
    const open = await update(FIRST);
    expect(await open(`http://shop${CONFIG}`, 'cors')).toContain('platformHost');
    serverOff();
    expect(await open('http://shop/staff')).toContain(FIRST);
    expect(await open(`http://shop${CONFIG}`, 'cors')).toContain('platformHost');
    kept.delete(`bms-assets-${FIRST}`);
    const gone = await open('http://shop/staff');
    expect(gone).toContain('BMS cannot be reached right now');
    expect(gone).not.toContain('Error 1033');
  });
});
