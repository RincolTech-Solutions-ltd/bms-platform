import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Me } from '../src/api/client';
import { mockMe } from '../src/api/retail-mock';

// The installed app opened with the data off (issue #1053, the HATS owner's second offline report, ADR-150, NFR-OFF-01,
// FR-RET-104). The layout harness of issue #1032 (offline-start.layout.test.ts) has no service worker, so it never proved
// what the shop's phone does: a cold start of the shell itself with no network. Here the production build (dist/, from
// npm run build) is served exactly as the web container's Caddyfile serves it (hashed files immutable or 404, every other
// path index.html, no-cache), the real generated service worker registers and installs, and then the network goes away
// for real: the server stops and the browser context goes offline. Each cold start must show the app on the profile saved
// on the phone (ADR-146), never Chrome's own error page. The backend is a fake on the same server, answering what the
// first online visit reads; every id, name and amount is invented.

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
// The next build, for a deploy: CI builds it with BMS_BUILD_SALT=next npx vite build --outDir dist-next (every file renamed).
const DIST_NEXT = fileURLToPath(new URL('../dist-next/', import.meta.url));
const HELP = fileURLToPath(new URL('../public/help/', import.meta.url));
const OPEN_MS = 15_000;
const SAVED_SALES = '1053 sales';

const me = { ...mockMe('sales'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.default_branch_id ?? '';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

/** What the fake backend answers: the same reads offline-start.layout.test.ts answers, plus the business's manifest. */
function backend(path: string): { status: number; body: unknown } {
  if (path === '/healthz') return { status: 200, body: { status: 'UP' } };
  if (path === '/api/v1/auth/refresh') return { status: 200, body: { access_token: 'test-token-1053' } };
  if (path === '/api/v1/me') return { status: 200, body: me };
  if (path.startsWith('/api/v1/retail/products')) {
    return {
      status: 200,
      body: { items: [{ id: 'p1', code: 'TST-0001', description: 'Test item 1053', unit: 'piece', category: 'Test', sell_minor: 1000, active: true, qty: '10.000' }] },
    };
  }
  if (path === '/api/v1/retail/reports/valuation') return { status: 200, body: { rows: [{ branch_id: branch, qty: '10.000' }] } };
  if (path === '/api/v1/retail/sales/summary') {
    return {
      status: 200,
      body: {
        group_by: 'year', levels: ['year'], has_more: false, currency: 'UGX', available_levels: ['year'],
        items: [{ key: '2026', label: '2026', period: '2026', from: '2026-01-01', to: '2026-12-31', sales_count: 1053, total_minor: 7654321 }],
      },
    };
  }
  if (path === '/api/v1/billing/notice') return { status: 404, body: {} };
  if (path === '/api/v1/branding/app/manifest.webmanifest') {
    return {
      status: 200,
      body: { name: 'Test Shop 1053', short_name: 'Test Shop', start_url: '/staff?start=main', scope: '/', display: 'standalone', icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }] },
    };
  }
  return { status: 200, body: {} };
}

interface Shop {
  origin: string;
  /** Every path the server answered, in order, for the report of a failure. */
  served: string[];
  /** The network goes away: the server stops answering and drops every open connection. */
  stop(): Promise<void>;
  /** Paths this returns true for are left unanswered for good: a link that never answers (the request hangs, never fails). */
  hang: (path: string) => boolean;
  /** Text added to sw.js from now on: a new build's worker, byte for byte different, as every deploy makes. */
  nextWorker: string;
  /** The build served now; a deploy switches it. Hashed files of the other build stay servable (ADR-078). */
  root: string;
}

/**
 * Serves dist/ the way frontend/Caddyfile does, with the fake backend under /api/ and /healthz. `dropOnce` names paths whose
 * first request fails (503), as a weak mobile link does in the middle of the service worker's install.
 */
async function openShop(dropOnce: (path: string) => boolean = () => false): Promise<Shop> {
  if (!existsSync(join(DIST, 'sw.js'))) throw new Error('dist/sw.js is missing: run npm run build before this test');
  const served: string[] = [];
  const dropped = new Set<string>();
  const shop = { hang: (_path: string) => false, nextWorker: '', root: DIST };
  const send = (res: ServerResponse, status: number, type: string, cache: string, body: string | Buffer) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': cache });
    res.end(body);
  };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://shop');
    const path = decodeURIComponent(url.pathname);
    served.push(path);
    if (shop.hang(path)) return;
    if (dropOnce(path) && !dropped.has(path)) {
      // A gateway that gave up on a weak link. A bare connection reset is not enough: Chrome quietly retries a request whose
      // reused connection was reset (the first run of this test saw two requests and a clean install).
      dropped.add(path);
      send(res, 503, 'text/plain', 'no-store', '503 Service Unavailable');
      return;
    }
    if (path === '/app-config.json') {
      send(res, 200, 'application/json', 'no-cache', JSON.stringify({ tenantHostPattern: '{slug}.localhost', platformHost: 'localhost' }));
      return;
    }
    if (path.startsWith('/api/') || path === '/healthz') {
      const answer = backend(path);
      send(res, answer.status, 'application/json', 'no-store', JSON.stringify(answer.body));
      return;
    }
    const at = (root: string) => {
      const file = normalize(join(root, path));
      return file.startsWith(root) && existsSync(file) && statSync(file).isFile() ? file : null;
    };
    const file = at(shop.root);
    if (path.startsWith('/assets/') || /^\/workbox-[^/]*\.js$/.test(path)) {
      // The previous build's hashed files stay servable after a deploy (ADR-078, try_files {path} /previous{path}).
      const found = file ?? at(shop.root === DIST ? DIST_NEXT : DIST);
      if (found) send(res, 200, TYPES[extname(found)] ?? 'application/octet-stream', 'public, max-age=31536000, immutable', readFileSync(found));
      else send(res, 404, 'text/plain', 'no-store', '404 Not Found');
      return;
    }
    const target = file ?? join(shop.root, 'index.html');
    const body = path === '/sw.js' && shop.nextWorker ? `${readFileSync(target, 'utf8')}\n${shop.nextWorker}\n` : readFileSync(target);
    send(res, 200, TYPES[extname(target)] ?? 'application/octet-stream', 'no-cache', body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return Object.assign(shop, {
    // A business host, as the shop's own address is ({slug}.localhost under the app-config above).
    origin: `http://shop1053.localhost:${port}`,
    served,
    stop: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  });
}

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ args: ['--host-resolver-rules=MAP *.localhost 127.0.0.1'] });
});

afterAll(async () => {
  await browser?.close();
});

async function newPhone(serviceWorkers: 'allow' | 'block' = 'allow'): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers });
  // The geolocation prompt of a cold start on Sell is answered up front, as a returning seller's phone already has.
  await context.addInitScript(() => {
    try {
      window.localStorage.setItem('bms.entry-location', 'no');
    } catch {
      // A private window may refuse storage; the prompt would show once, not fail the page.
    }
  });
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(`page console.error: ${m.text()}`);
  });
  return { context, page };
}

/**
 * Waits until the service worker is active, controls the page and holds the shell (index.html) in its cache, or until the
 * install has visibly failed, or `ms` has passed. Returns what it found, for the report.
 */
async function workerSettled(page: Page, ms: number): Promise<string> {
  return page.evaluate(async (limit) => {
    const until = Date.now() + limit;
    for (;;) {
      const reg = await navigator.serviceWorker.getRegistration();
      let shell = false;
      for (const name of await caches.keys()) {
        if (await (await caches.open(name)).match('/index.html', { ignoreSearch: true })) shell = true;
      }
      const state = `registered ${reg ? 'yes' : 'no'}, installing ${reg?.installing ? 'yes' : 'no'}, waiting ${reg?.waiting ? 'yes' : 'no'}, active ${reg?.active?.state ?? 'none'}, controls the page ${navigator.serviceWorker.controller ? 'yes' : 'no'}, shell cached ${shell ? 'yes' : 'no'}, caches [${(await caches.keys()).join(', ')}]`;
      if (reg?.active?.state === 'activated' && navigator.serviceWorker.controller && shell && !reg.installing) return `ready: ${state}`;
      if (reg && !reg.installing && !reg.waiting && !reg.active) return `install failed: ${state}`;
      if (Date.now() > until) return `not ready after ${limit}ms: ${state}`;
      await new Promise((r) => setTimeout(r, 250));
    }
  }, ms);
}

/** The first online visit: Sell, then All sales, which saves the profile, the catalogue and the sales read to the phone; with
 * a worker, then More until it says ready for offline. */
async function firstOnlineVisit(page: Page, shop: Shop, withWorker = true): Promise<string> {
  await page.goto(`${shop.origin}/staff/retail/sale`);
  await page.getByRole('heading', { name: 'Record a sale', level: 1 }).waitFor({ timeout: 30_000 });
  await page.goto(`${shop.origin}/staff/retail/sales`);
  await page.getByText(SAVED_SALES).first().waitFor({ timeout: 30_000 });
  // The kept reads write to the device SAVE_AFTER_MS (2 s) after the read lands.
  await page.waitForTimeout(2500);
  if (!withWorker) return 'no service worker';
  // More says when the app itself is saved on the phone (ADR-150): the shell precached and every script and style of the
  // build saved at run time. That is the moment the owner can turn the data off.
  await page.goto(`${shop.origin}/staff/more`);
  const line = page.getByTestId('offline-ready');
  await page.getByText(/^Ready for offline: yes, saved today at \d\d:\d\d\.$/).waitFor({ timeout: 90_000 }).catch(async (e: unknown) => {
    throw new Error(`More never said ready for offline: "${await line.innerText().catch(() => 'no line')}". ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
  });
  console.log(`after the first online visit, More says: ${await line.innerText()}`);
  const worker = await workerSettled(page, 60_000);
  console.log(`after the first online visit: ${worker}`);
  return worker;
}

/** The network goes away for real: the server stops and the phone's connection is off. */
async function dataOff(context: BrowserContext, shop: Shop): Promise<void> {
  await shop.stop();
  await context.setOffline(true);
}

/** Opens `to` as a cold navigation (or reloads), failing with the browser's own error if Chrome's offline page showed instead. */
async function coldOpen(page: Page, what: string, open: () => Promise<unknown>, worker: string): Promise<void> {
  try {
    await open();
  } catch (e) {
    throw new Error(`${what}: Chrome showed its own offline page instead of the app (${e instanceof Error ? e.message.split('\n')[0] : String(e)}). Service worker: ${worker}`);
  }
  expect(page.url(), `${what}: the browser's own error page`).not.toMatch(/^chrome-error:/);
}

const banner = (page: Page) => page.locator('.offline-banner');

describe('the installed app opened with the data off, through its real service worker (issue #1053)', () => {
  it('after one online visit: a reload, the manifest start_url and a deep route each open the app on the saved profile', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone();
    const worker = await firstOnlineVisit(page, shop);
    await dataOff(context, shop);

    const reloaded = Date.now();
    await coldOpen(page, '(a) reload', () => page.reload(), worker);
    await banner(page).waitFor({ timeout: OPEN_MS });
    await page.getByText(/^Ready for offline: yes/).waitFor({ timeout: OPEN_MS });
    console.log(`(a) reload offline: More with the offline banner and "${await page.getByTestId('offline-ready').innerText()}" in ${Date.now() - reloaded}ms`);

    const started = Date.now();
    await coldOpen(page, '(b) start_url /staff?start=main', () => page.goto(`${shop.origin}/staff?start=main`), worker);
    await banner(page).waitFor({ timeout: OPEN_MS });
    expect(await banner(page).innerText()).toContain('You are offline');
    expect(new URL(page.url()).pathname).not.toMatch(/^\/sign-in/);
    console.log(`(b) start_url offline: the staff app on the saved profile with the offline banner in ${Date.now() - started}ms`);

    const deep = Date.now();
    await coldOpen(page, '(c) deep route /staff/retail/sales', () => page.goto(`${shop.origin}/staff/retail/sales`), worker);
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: OPEN_MS });
    console.log(`(c) deep route offline: All sales with its saved figures in ${Date.now() - deep}ms`);

    const sell = Date.now();
    await coldOpen(page, '(c) deep route /staff/retail/sale', () => page.goto(`${shop.origin}/staff/retail/sale`), worker);
    await page.getByRole('heading', { name: 'Record a sale', level: 1 }).waitFor({ timeout: OPEN_MS });
    console.log(`(c) deep route offline: the Sell screen in ${Date.now() - sell}ms`);

    // (d) Android discarded the page in the background (the owner's video: WhatsApp, then back from recent apps): the app comes
    // back as a new page with no network, at the manifest's start_url, with and without its query, and at the main address.
    await page.close();
    for (const to of ['/staff?start=main', '/staff', '/']) {
      const again = await context.newPage();
      const opened = Date.now();
      await coldOpen(again, `(d) a new page after the old one was discarded, ${to}`, () => again.goto(`${shop.origin}${to}`), worker);
      await banner(again).waitFor({ timeout: OPEN_MS });
      expect(new URL(again.url()).pathname).not.toMatch(/^\/sign-in/);
      console.log(`(d) discarded and reopened at ${to}: the app on the saved profile with the offline banner in ${Date.now() - opened}ms`);
      await again.close();
    }
    await context.close();
  });

  it('a weak link drops one non-shell file during the install: the shell still installs and the app opens offline', async () => {
    // The first help picture (one of about a hundred the old worker precached): its first request fails.
    const picture = readdirSync(HELP).filter((n) => n.endsWith('.webp')).sort()[0] ?? '';
    const shop = await openShop((path) => path === `/help/${picture}`);
    const { context, page } = await newPhone();
    const worker = await firstOnlineVisit(page, shop);
    console.log(`dropped during the install: /help/${picture} (${shop.served.filter((p) => p === `/help/${picture}`).length} request(s) for it)`);
    await dataOff(context, shop);
    await coldOpen(page, 'cold start after a dropped file', () => page.goto(`${shop.origin}/staff/retail/sales`), worker);
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: OPEN_MS });
    await banner(page).waitFor({ timeout: OPEN_MS });
    await context.close();
  });

  it('the cache storage cleared while the worker stays registered: a plain page from the worker itself, never the browser error', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone();
    const worker = await firstOnlineVisit(page, shop);
    // What the phone does when it evicts the site's cache storage under pressure, or a cleaner app clears it: the worker
    // stays registered, the saved data in IndexedDB stays, every cache is gone.
    await page.evaluate(async () => {
      for (const name of await caches.keys()) await caches.delete(name);
    });
    await dataOff(context, shop);
    await coldOpen(page, 'reload with the caches cleared', () => page.reload(), worker);
    // Nothing of the app is left to open, so the worker's own offline page, which names what is saved, never the browser's.
    await page.getByRole('heading', { name: 'No internet', level: 1 }).waitFor({ timeout: OPEN_MS });
    await page.getByText('Signed in: Test Seller 01').waitFor({ timeout: OPEN_MS });
    console.log(`caches cleared: the worker's own offline page, naming the saved profile: ${(await page.locator('body').innerText()).replace(/\s+/g, ' ')}`);
    await context.close();
  });

  it('the cache storage cleared, then one start with the network: the app saves itself again, More says yes, and it opens offline', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone();
    const worker = await firstOnlineVisit(page, shop);
    await page.evaluate(async () => {
      for (const name of await caches.keys()) await caches.delete(name);
    });
    // The runbook's recovery: data on, open the app, wait for yes on More (review of #1054: no deploy needed for it).
    await page.goto(`${shop.origin}/staff/more`);
    await page.getByText(/^Ready for offline: yes, saved today at \d\d:\d\d\.$/).waitFor({ timeout: 90_000 });
    console.log(`caches cleared, then one start online: More says "${await page.getByTestId('offline-ready').innerText()}"`);
    await dataOff(context, shop);
    await coldOpen(page, 'cold start after the app saved itself again', () => page.goto(`${shop.origin}/staff/retail/sale`), worker);
    await page.getByRole('heading', { name: 'Record a sale', level: 1 }).waitFor({ timeout: OPEN_MS });
    await context.close();
  });

  it('a deploy whose install the data cuts off: the new build never takes over half saved, and Sell still opens offline', async () => {
    if (!existsSync(join(DIST_NEXT, 'sw.js'))) throw new Error('dist-next/sw.js is missing: run BMS_BUILD_SALT=next npx vite build --outDir dist-next');
    const shop = await openShop();
    const { context, page } = await newPhone();
    const worker = await firstOnlineVisit(page, shop);
    // The deploy: everything of the next build arrives but its Sell screen's file, which never does (the data goes off a few
    // seconds in, review of #1054). Only that file hangs, so the rest of the install, workbox's own precache included, ends.
    const sell = /^\/assets\/sale-[A-Za-z0-9_-]+-next\.js$/;
    shop.hang = (p) => sell.test(p);
    shop.root = DIST_NEXT;
    void page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update())).catch(() => undefined);
    await page.waitForTimeout(5000);
    await dataOff(context, shop);
    // The cut-off install ends one way or the other (taken over, or failed and gone) before the phone is opened again.
    const settled = await page.evaluate(async () => {
      const until = Date.now() + 60_000;
      for (;;) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (!reg?.installing && !reg?.waiting) return `installing no, waiting no, active ${reg?.active?.state ?? 'none'}`;
        if (Date.now() > until) return 'still installing after 60 s';
        await new Promise((r) => setTimeout(r, 250));
      }
    });
    console.log(`a deploy cut off mid-install, once the install ended: ${settled}`);
    await coldOpen(page, 'cold start with a deploy cut off', () => page.goto(`${shop.origin}/staff?start=main`), worker);
    await banner(page).waitFor({ timeout: OPEN_MS });
    await coldOpen(page, 'Sell after a deploy cut off', () => page.goto(`${shop.origin}/staff/retail/sale`), worker);
    await page.getByRole('heading', { name: 'Record a sale', level: 1 }).waitFor({ timeout: OPEN_MS });
    console.log(`a deploy cut off mid-install: Sell opened offline on the build already saved (${await workerSettled(page, 5_000)})`);
    await context.close();
  });

  it('a deploy with the network on: the new build is saved before it takes over, More says yes for it, and it opens offline', async () => {
    if (!existsSync(join(DIST_NEXT, 'sw.js'))) throw new Error('dist-next/sw.js is missing: run BMS_BUILD_SALT=next npx vite build --outDir dist-next');
    const shop = await openShop();
    const { context, page } = await newPhone();
    const worker = await firstOnlineVisit(page, shop);
    shop.root = DIST_NEXT;
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration())?.update();
    });
    await page.getByText('A new version is ready. It starts when you are not busy.').waitFor({ timeout: 90_000 });
    await page.goto(`${shop.origin}/staff/more`);
    await page.getByText(/^Ready for offline: yes, saved today at \d\d:\d\d\.$/).waitFor({ timeout: 90_000 });
    const nextServed = shop.served.filter((p) => p.endsWith('-next.js')).length;
    await dataOff(context, shop);
    await coldOpen(page, 'Sell on the new build', () => page.goto(`${shop.origin}/staff/retail/sale`), worker);
    await page.getByRole('heading', { name: 'Record a sale', level: 1 }).waitFor({ timeout: OPEN_MS });
    const scripts = await page.evaluate(() => [...document.querySelectorAll('script[src]')].map((s) => s.getAttribute('src') ?? ''));
    expect(scripts.some((src) => src.endsWith('-next.js')), `the page runs the new build: ${scripts.join(', ')}`).toBe(true);
    console.log(`a deploy with the network on: ${nextServed} files of the new build saved before it took over; Sell opened offline on it`);
    await context.close();
  });

  it('a new version ready, then the link stops answering and the person leaves and comes back: nothing reloads, and a reopen opens the app', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone();
    const worker = await firstOnlineVisit(page, shop);
    await page.goto(`${shop.origin}/staff/retail/sales`);
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: 30_000 });
    // A deploy: the next build's worker installs and takes over, and the app says a new version is ready (ADR-088).
    shop.nextWorker = '// the next build (issue #1053 test)';
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration())?.update();
    });
    await page.getByText('A new version is ready. It starts when you are not busy.').waitFor({ timeout: 60_000 });
    // The link stops answering while navigator.onLine stays true, as the owner's phone said connected; the app finds out by
    // its own health ping (ADR-067 decision 4) and shows the offline banner.
    await shop.stop();
    await banner(page).waitFor({ timeout: 60_000 });
    await page.evaluate(() => {
      (window as unknown as { stayed1053?: boolean }).stayed1053 = true;
    });
    // The person leaves for WhatsApp and comes back: both are safe moments to update (ADR-088 as amended), never with no network.
    for (const state of ['hidden', 'visible'] as const) {
      await page.evaluate((v) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
      await page.waitForTimeout(3000);
    }
    expect(await page.evaluate(() => (window as unknown as { stayed1053?: boolean }).stayed1053), 'the update reloaded the page with no network').toBe(true);
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: 1000 });
    console.log('a new version ready, hidden then shown with no answering network: the page stayed, nothing reloaded');
    // Android then discards it, and the person reopens it from recent apps with the data off: the new worker serves the shell.
    await context.setOffline(true);
    await coldOpen(page, 'reopened after the update was held', () => page.goto(`${shop.origin}/staff?start=main`), worker);
    await banner(page).waitFor({ timeout: OPEN_MS });
    await context.close();
  });

  it('a new version still installing when the data goes off: the worker that is there keeps opening the app', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone();
    const worker = await firstOnlineVisit(page, shop);
    shop.nextWorker = '// the next build (issue #1053 test)';
    void page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update())).catch(() => undefined);
    await dataOff(context, shop);
    // Whether the new worker finished first or failed with the network gone, a cold start opens the app.
    await coldOpen(page, 'cold start with an update cut off', () => page.goto(`${shop.origin}/staff/retail/sales`), worker);
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: OPEN_MS });
    await banner(page).waitFor({ timeout: OPEN_MS });
    console.log(`an update cut off by the data going off: ${await workerSettled(page, 5_000)}`);
    await context.close();
  });

  it('no service worker at all (iOS Chrome) and a link that never answers: every start ends on the app or a plain line, never Loading for ever', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone('block');
    // A phone that has used the app: it starts at the main address (ADR-132), which opens the staff area's Home on the way to
    // the person's own screen, so those files are in the phone's cache as on any phone in use.
    await page.goto(`${shop.origin}/`);
    await page.waitForURL(/\/staff/, { timeout: 30_000 });
    await page.waitForTimeout(2000);
    await firstOnlineVisit(page, shop, false);
    // What the phone's own cache holds is what the first visit fetched (hashed files are kept a year); everything else, the
    // backend and the host configuration never answer. The page itself still comes (the browser's cache, as on iOS).
    const seen = new Set(shop.served.filter((p) => p.startsWith('/assets/')));
    shop.hang = (p) => p.startsWith('/api/') || p === '/healthz' || p === '/app-config.json' || (p.startsWith('/assets/') && !seen.has(p));
    const budget = 30_000;
    const loader = page.locator('.brand-loader');
    /** What was on screen when a wait ran out, for the report. */
    const onScreen = async (e: unknown) => {
      throw new Error(`${e instanceof Error ? e.message.split('\n')[0] : String(e)} at ${page.url()}, showing: ${(await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)}`);
    };

    let started = Date.now();
    await page.reload();
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: budget }).catch(onScreen);
    await banner(page).waitFor({ timeout: budget }).catch(onScreen);
    console.log(`no worker, reload of All sales: saved figures and the offline banner in ${Date.now() - started}ms`);

    started = Date.now();
    await page.goto(`${shop.origin}/`);
    await banner(page).waitFor({ timeout: budget }).catch(onScreen);
    console.log(`no worker, the main address: the app on the saved profile in ${Date.now() - started}ms (at ${new URL(page.url()).pathname})`);

    started = Date.now();
    await page.goto(`${shop.origin}/staff/approvals`);
    await page.getByText('No internet, and this screen is not saved on this phone yet. It opens when the internet is back.').waitFor({ timeout: budget }).catch(onScreen);
    expect(await loader.count(), 'a Loading still on screen').toBe(0);
    console.log(`no worker, a screen never opened before: the plain line in ${Date.now() - started}ms`);
    await context.close();
    await shop.stop();
  });
});
