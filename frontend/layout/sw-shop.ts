import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import type { Browser, BrowserContext, Page } from 'playwright';
import { expect } from 'vitest';
import type { Me } from '../src/api/client';
import { businessToday } from '../src/api/business-day';
import { mockMe } from '../src/api/retail-mock';

// The shop the service worker tests open (issues #1053 and #1425): the production build served as frontend/Caddyfile serves it, a fake
// backend on the same server, a second build to deploy, and a phone. Every id, name and amount is invented.

export const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
// The next build, for a deploy: CI builds it with BMS_BUILD_SALT=next npx vite build --outDir dist-next (every file renamed).
export const DIST_NEXT = fileURLToPath(new URL('../dist-next/', import.meta.url));
export const OPEN_MS = 15_000;
export const SAVED_SALES = '1053 sales';
const TODAY = businessToday();

export const me = { ...mockMe('sales'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
export const branch = me.default_branch_id ?? '';

export const TYPES: Record<string, string> = {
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
export function backend(path: string): { status: number; body: unknown } {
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
        // One answer for every level (All sales asks for the days and the ways of paying, issue #1509): today, whose key is a day.
        group_by: 'day', levels: ['day'], has_more: false, currency: 'UGX', available_levels: ['day'],
        items: [{ key: TODAY, label: TODAY, period: TODAY, from: TODAY, to: TODAY, sales_count: 1053, total_minor: 7654321 }],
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

export interface Shop {
  origin: string;
  /** Every path the server answered, in order, for the report of a failure. */
  served: string[];
  /** The network goes away: the server stops answering and drops every open connection. */
  stop(): Promise<void>;
  /** Every connection breaks off, and the server is there again at once: what was on its way never comes. */
  cut(): void;
  /** Paths this returns true for are left unanswered for good: a link that never answers (the request hangs, never fails). */
  hang: (path: string) => boolean;
  /** How long the answer to a path takes to start, on top of the link: a weak line. */
  slow: (path: string) => number;
  /** Text added to sw.js from now on: a new build's worker, byte for byte different, as every deploy makes. */
  nextWorker: string;
  /** The build served now; a deploy switches it. Hashed files of the other build stay servable (ADR-078). */
  root: string;
  /** Paths that the web container of the other build answers: a release while both run (ADR-083). Files under /assets/ come from either. */
  other: (path: string) => boolean;
  /** A server in the middle of a release: it names the new build and still answers with the old page (issue #1425). */
  oldPage: boolean;
  /** Refreshes sent with a cookie that was already used: a real server ends the session on one (ADR-014). */
  reused: number;
  /** What the next answer for a path is instead of the file: 'lost', a gateway that gave up, or 'spoilt', half a script that is kept for a year (#1670). */
  trouble: (path: string) => 'lost' | 'spoilt' | null;
  /** The whole server is away and the gateway in front of it answers 502 to everything (issue #1705). */
  away: () => boolean;
  /** The business has a logo (#1672): its icon is a picture of its own, not the app's. */
  logo: boolean;
  /** The files of the build before are gone, as weeks after a deploy. */
  previousGone: boolean;
  /** How many API answers from now on refuse the app as too old (426, ADR-088 decision 3); one is enough for its update screen. */
  tooOld: number;
  /** The link: how long each answer takes to start, and how fast all of them together come (their gzipped size). Null is no limit. */
  link: { ms: number; kbps: number } | null;
}

/**
 * Serves dist/ the way frontend/Caddyfile does, with the fake backend under /api/ and /healthz. `dropOnce` names paths whose
 * first request fails (503), as a weak mobile link does in the middle of the service worker's install.
 */
export async function openShop(dropOnce: (path: string) => boolean = () => false): Promise<Shop> {
  if (!existsSync(join(DIST, 'sw.js'))) throw new Error('dist/sw.js is missing: run npm run build before this test');
  const served: string[] = [];
  const dropped = new Set<string>();
  let session = 0;
  const shop: Pick<Shop, 'hang' | 'slow' | 'nextWorker' | 'root' | 'other' | 'oldPage' | 'reused' | 'tooOld' | 'link' | 'trouble' | 'away' | 'previousGone' | 'logo'> = { logo: false, away: () => false, trouble: (_path: string) => null, previousGone: false, hang: (_path: string) => false, slow: (_path: string) => 0, nextWorker: '', root: DIST, other: (_path: string) => false, oldPage: false, reused: 0, tooOld: 0, link: null };
  // One link for the whole phone: answers wait their turn for its speed, as page, worker and install do on a real one. Done here and
  // not in the browser, whose own throttling leaves the service worker's requests out.
  let free = 0;
  const sizes = new Map<string, number>();
  const send = (res: ServerResponse, status: number, type: string, cache: string, body: string | Buffer) => {
    const answer = () => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': cache });
      res.end(body);
    };
    if (!shop.link) return answer();
    const key = createHash('sha1').update(body).digest('hex');
    const bytes = sizes.get(key) ?? gzipSync(body).length;
    sizes.set(key, bytes);
    free = Math.max(free, Date.now() + shop.link.ms) + (bytes * 8) / shop.link.kbps;
    setTimeout(answer, free - Date.now());
  };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const wait = shop.slow((req.url ?? '/').split('?')[0]!);
    if (wait > 0) setTimeout(() => serve(req, res), wait);
    else serve(req, res);
  });
  const serve = (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://shop');
    const path = decodeURIComponent(url.pathname);
    served.push(path);
    if (shop.hang(path)) return;
    if (shop.away()) return send(res, 502, 'text/plain', 'no-store', '502 Bad Gateway');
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
    if (path === '/api/v1/me' && shop.tooOld > 0) {
      shop.tooOld -= 1;
      send(res, 426, 'application/problem+json', 'no-store', JSON.stringify({ code: 'app_too_old', detail: 'A new version of the app is ready.' }));
      return;
    }
    if (path === '/api/v1/auth/refresh') {
      // Each refresh gives a new cookie and takes only the last one it gave, as the server does; the first visit has none yet.
      const sent = /(?:^|; )refresh=(\d+)/.exec(req.headers.cookie ?? '')?.[1];
      if (sent !== undefined && Number(sent) !== session) shop.reused += 1;
      const signedIn = shop.reused === 0;
      if (signedIn) res.setHeader('Set-Cookie', `refresh=${++session}; Path=/api/v1/auth; HttpOnly`);
      send(res, signedIn ? 200 : 401, 'application/json', 'no-store', JSON.stringify(signedIn ? { access_token: `test-token-${session}` } : {}));
      return;
    }
    if (shop.logo && path === '/api/v1/branding') {
      send(res, 200, 'application/json', 'no-store', JSON.stringify({ display_name: 'Test Shop 1053', theme_primary: '#7A1F4B', theme_text: '#FFFFFF', logo_url: '/api/v1/branding/logo?v=1' }));
      return;
    }
    if (shop.logo && /^\/api\/v1\/branding\/(logo|app\/icon-192\.png)$/.test(path)) {
      send(res, 200, 'image/png', 'public, max-age=3600', readFileSync(join(DIST, 'icons/icon-192.png')));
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
    const root = shop.other(path) ? (shop.root === DIST ? DIST_NEXT : DIST) : shop.root;
    const file = at(root);
    if (path.startsWith('/assets/') || /^\/workbox-[^/]*\.js$/.test(path)) {
      // The previous build's hashed files stay servable after a deploy (ADR-078, try_files {path} /previous{path}).
      const trouble = shop.trouble(path);
      if (trouble === 'lost') return send(res, 503, 'text/plain', 'no-store', '503 Service Unavailable');
      if (trouble === 'spoilt') return send(res, 200, TYPES['.js']!, 'public, max-age=31536000, immutable', 'export {');
      const found = file ?? (shop.previousGone ? null : at(shop.root === DIST ? DIST_NEXT : DIST));
      if (found) send(res, 200, TYPES[extname(found)] ?? 'application/octet-stream', 'public, max-age=31536000, immutable', readFileSync(found));
      else send(res, 404, 'text/plain', 'no-store', '404 Not Found');
      return;
    }
    const pages = shop.oldPage ? DIST : root;
    const target = file && path !== '/index.html' ? file : join(pages, 'index.html');
    const body = path === '/sw.js' && shop.nextWorker ? `${readFileSync(target, 'utf8')}\n${shop.nextWorker}\n` : readFileSync(target);
    send(res, 200, TYPES[extname(target)] ?? 'application/octet-stream', 'no-cache', body);
  };
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return Object.assign(shop, {
    // A business host, as the shop's own address is ({slug}.localhost under the app-config above).
    origin: `http://shop1053.localhost:${port}`,
    served,
    cut: () => server.closeAllConnections(),
    stop: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  });
}

export async function newPhone(browser: Browser, serviceWorkers: 'allow' | 'block' = 'allow'): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers });
  // The geolocation prompt of a cold start on Sell is answered up front, as a returning seller's phone already has.
  // Nothing is new to this person (issue #1623), whatever the app brought lately.
  await context.addInitScript((person) => {
    try {
      if (window.localStorage.getItem(`bms.whatsNew.${person}`) === null) window.localStorage.setItem(`bms.whatsNew.${person}`, 'first');
      window.localStorage.setItem('bms.entry-location', 'no');
    } catch {
      // A private window may refuse storage; the prompt would show once, not fail the page.
    }
  }, me.user_id);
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
export async function workerSettled(page: Page, ms: number): Promise<string> {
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
export async function firstOnlineVisit(page: Page, shop: Shop, withWorker = true): Promise<string> {
  await page.goto(`${shop.origin}/staff/retail/sale`);
  await page.getByRole('heading', { name: 'Sell', level: 1 }).waitFor({ timeout: 30_000 });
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
export async function dataOff(context: BrowserContext, shop: Shop): Promise<void> {
  await shop.stop();
  await context.setOffline(true);
}

/** Opens `to` as a cold navigation (or reloads), failing with the browser's own error if Chrome's offline page showed instead. */
export async function coldOpen(page: Page, what: string, open: () => Promise<unknown>, worker: string): Promise<void> {
  try {
    await open();
  } catch (e) {
    throw new Error(`${what}: Chrome showed its own offline page instead of the app (${e instanceof Error ? e.message.split('\n')[0] : String(e)}). Service worker: ${worker}`);
  }
  expect(page.url(), `${what}: the browser's own error page`).not.toMatch(/^chrome-error:/);
}

export const banner = (page: Page) => page.locator('.offline-banner');
