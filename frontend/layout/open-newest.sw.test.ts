import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, type Browser, type BrowserContext, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { screenRoutes } from '../src/app/screen-routes';
import { banner, DIST, DIST_NEXT, firstOnlineVisit, newPhone, OPEN_MS, openShop, SAVED_SALES, type Shop } from './sw-shop';

// Opening the app after a release shows the new version the first time (issue #1425, ADR-088 amended, FR-RET-103), in real browsers with
// two builds: dist is on the phone, then dist-next (every file renamed) is what the server serves. In every case one file of
// the new build never arrives, so its own worker never takes over during a test: what opens the new build is this change alone.

const LINK = '/staff/retail/sales?from=link';
const NEXT = existsSync(join(DIST_NEXT, 'offline-files.json'))
  ? (JSON.parse(readFileSync(join(DIST_NEXT, 'offline-files.json'), 'utf8')) as { build: string; shell: string[] })
  : null;

/** Which build the open page runs, and how many times the app loaded in this browser's window since `LOADS` was cleared. */
const runsNext = (page: Page) => page.evaluate((build) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === build, NEXT?.build);
const loads = (page: Page) => page.evaluate(() => Number(localStorage.getItem('test-loads') ?? '0'));

async function countLoads(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    if (window.top !== window) return;
    try {
      localStorage.setItem('test-loads', String(Number(localStorage.getItem('test-loads') ?? '0') + 1));
    } catch {
      // Refused storage counts nothing.
    }
  });
}

/** The release: the new build is served, but a file only Sell needs does not arrive, so the new worker never takes over by itself. */
function release(shop: Shop): void {
  const list = JSON.parse(readFileSync(join(DIST_NEXT, 'screen-files.json'), 'utf8')) as { files: string[]; screens: Record<string, number[]> };
  const sales = new Set(list.screens['/staff/retail/sales']);
  const only = list.files[(list.screens['/staff/retail/sale'] ?? []).find((n) => !sales.has(n)) ?? -1];
  if (!only) throw new Error('Sell has no file of its own');
  shop.root = DIST_NEXT;
  shop.hang = (path) => path === `/${only}`;
}

/** What the check decided and when, from the browser's own timeline. */
const decided = (page: Page) => page.evaluate(() => performance.getEntriesByType('mark').filter((m) => m.name.startsWith('bms-open')).map((m) => `${m.name.slice(9)} at ${Math.round(m.startTime)}ms`).join(', '));

/** A new tab opened on the link, as from a message; the saved sales are on screen when it answers. */
async function openLink(context: BrowserContext, shop: Shop, address = LINK): Promise<{ page: Page; ms: number }> {
  const page = await context.newPage();
  await page.goto('about:blank');
  const started = Date.now();
  await page.goto(`${shop.origin}${address}`, { waitUntil: 'commit' });
  await page.getByText(SAVED_SALES).first().waitFor({ timeout: OPEN_MS });
  return { page, ms: Date.now() - started };
}

/** Leaves the page time for a reload it should not make, then says it made none. */
async function staysOld(page: Page, before: number): Promise<void> {
  await page.waitForTimeout(4_000);
  expect(await runsNext(page), 'the page runs the new build').toBe(false);
  expect(await loads(page)).toBe(before + 1);
  await page.getByText(SAVED_SALES).first().waitFor({ timeout: 1_000 });
}

describe.each([
  ['Chromium', chromium, ['--host-resolver-rules=MAP *.localhost 127.0.0.1']],
  ['WebKit', webkit, []],
] as [string, BrowserType, string[]][])('opening the app after a release, in %s (issue #1425)', (name, engine, args) => {
  let browser: Browser;
  beforeAll(async () => {
    if (!NEXT) throw new Error('dist-next is missing: run BMS_BUILD_SALT=next npx vite build --outDir dist-next');
    browser = await engine.launch({ args });
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('a link opens the new build the first time, with one reload, its address kept and the person still signed in; with the data off the saved build is one tap away', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone(browser);
    await countLoads(context);
    await firstOnlineVisit(page, shop);
    release(shop);
    const before = await loads(page);
    const opened = await openLink(context, shop);
    await opened.page.waitForFunction((build) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === build, NEXT?.build, { timeout: OPEN_MS }).catch(async (e: unknown) => {
      throw new Error(`the new build never opened (${await decided(opened.page)}): ${String(e).split('\n')[0]}`);
    });
    await opened.page.getByText(SAVED_SALES).first().waitFor({ timeout: OPEN_MS });
    console.log(`${name}: a link after a release: the new build's screen in about ${opened.ms}ms`);
    await opened.page.waitForTimeout(3_000);
    expect(await loads(opened.page)).toBe(before + 2);
    expect(opened.page.url()).toBe(`${shop.origin}${LINK}`);
    // Pulled to refresh: still the new screen, and the session was never refreshed with a used cookie.
    await opened.page.reload();
    await opened.page.getByText(SAVED_SALES).first().waitFor({ timeout: OPEN_MS });
    expect(await runsNext(opened.page)).toBe(true);
    expect(shop.reused).toBe(0);
    // The data goes off, then a screen whose file never came: the app's own button opens the build that is saved whole.
    await shop.stop();
    await context.setOffline(true);
    await opened.page.evaluate(() => {
      history.pushState(history.state, '', '/staff/retail/sale');
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    });
    await opened.page.getByRole('button', { name: 'Load the page again' }).click({ timeout: 40_000 });
    await opened.page.getByRole('heading', { name: 'Record a sale', level: 1 }).waitFor({ timeout: OPEN_MS });
    await banner(opened.page).waitFor({ timeout: OPEN_MS });
    expect(await runsNext(opened.page)).toBe(false);
    await context.close();
  });

  it('a slow server, a screen whose own file is late, a server in the middle of the release, a sale waiting, a cart, and storage refused: the saved build opens and nothing reloads', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone(browser);
    await countLoads(context);
    await firstOnlineVisit(page, shop);
    release(shop);
    const saleFile = shop.hang;
    const old = async (what: string) => {
      const before = await loads(page);
      const opened = await openLink(context, shop);
      await staysOld(opened.page, before);
      console.log(`${name}: ${what}: the saved build in ${opened.ms}ms, no reload`);
      await opened.page.close();
    };

    shop.hang = (path) => path === '/app-build.json' || saleFile(path);
    await old('the build check never answered');
    shop.hang = (path) => path === '/index.html' || saleFile(path);
    await old('the new page never answered');
    // The page's own files come, the opened screen's does not: nothing may open that could end on a screen that is not there.
    shop.hang = (path) => /^\/assets\/sales-[A-Za-z0-9_-]+-next\.js$/.test(path) || saleFile(path);
    await old('the opened screen\'s own file never answered');
    shop.hang = saleFile;
    shop.oldPage = true;
    await old('the server says the new build and still sends the old page');
    shop.oldPage = false;

    const sale = (state: string | null) => page.evaluate((s) => new Promise<void>((resolve, reject) => {
      const asked = indexedDB.open('bms-offline');
      asked.onerror = () => reject(asked.error);
      asked.onsuccess = () => {
        const tx = asked.result.transaction('outbox', 'readwrite');
        if (s) tx.objectStore('outbox').put({ id: 'test-1425', scope: 'another-shop|another-person', state: s, occurredAt: '2026-01-05T08:00:00.000Z', branchId: 'b', branchName: 'Test shop', totalMinor: 1000, lines: [], provisionalNo: 'OFF-1425', attempts: 0, nextAttemptAt: 0 });
        else tx.objectStore('outbox').delete('test-1425');
        tx.oncomplete = () => { asked.result.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    }), state);
    await sale('queued');
    await old('a sale waiting to be sent');
    await sale(null);

    // A cart is this tab's own: the tab is loaded again with it, as after the phone put it away.
    await page.goto(`${shop.origin}/healthz`);
    await page.evaluate(() => sessionStorage.setItem('retail-draft-busy:sale', '1'));
    const before = await loads(page);
    await page.goto(`${shop.origin}${LINK}`);
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: OPEN_MS });
    await staysOld(page, before);

    await context.addInitScript(() => Object.defineProperty(window, 'sessionStorage', { configurable: true, get: () => { throw new DOMException('refused', 'SecurityError'); } }));
    await old('session storage refused');
    await context.close();
    await shop.stop();
  });

  it('another tab with work in it is left alone while a new tab opens the new build', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone(browser);
    await firstOnlineVisit(page, shop);
    await page.goto(`${shop.origin}/staff/retail/sale`);
    await page.getByRole('heading', { name: 'Record a sale', level: 1 }).waitFor({ timeout: OPEN_MS });
    await page.evaluate(() => {
      sessionStorage.setItem('retail-draft-busy:sale', '1');
      (window as unknown as { stayed1425?: boolean }).stayed1425 = true;
    });
    release(shop);
    const opened = await openLink(context, shop);
    await opened.page.waitForFunction((build) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === build, NEXT?.build, { timeout: OPEN_MS });
    await page.waitForTimeout(3_000);
    expect(await page.evaluate(() => (window as unknown as { stayed1425?: boolean }).stayed1425)).toBe(true);
    expect(await runsNext(page)).toBe(false);
    await context.close();
    await shop.stop();
  });

  // A slow phone must not get slower for this: the same phone, the same build, with and without the check, in turns. A tab that reloaded
  // within the minute asks nothing (one reload a minute), which is the app as it was. Times are to the figures on screen.
  const LINKS = [['no limit', null], ['4G, 100 ms and 8 Mbit/s', { ms: 100, kbps: 8_000 }], ['3G, 300 ms and 1.6 Mbit/s', { ms: 300, kbps: 1_600 }], ['weak, 800 ms and 0.4 Mbit/s', { ms: 800, kbps: 400 }]] as const;
  const median = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;

  async function timedOpen(context: BrowserContext, shop: Shop, check: boolean): Promise<{ page: Page; ms: number }> {
    const page = await context.newPage();
    if (!check) await page.addInitScript(() => sessionStorage.setItem('bms.staleReloadAt', String(Date.now())));
    const started = Date.now();
    await page.goto(`${shop.origin}${LINK}`, { waitUntil: 'commit' });
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: 30_000 });
    return { page, ms: Date.now() - started };
  }

  it('an ordinary open, with no release, takes at most 100 ms longer for asking, on every link', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone(browser);
    await firstOnlineVisit(page, shop);
    await page.close();
    await (await timedOpen(context, shop, true)).page.close();
    const over: string[] = [];
    for (const [what, link] of LINKS) {
      shop.link = link;
      const before: number[] = [];
      const after: number[] = [];
      for (let i = 0; i < (link ? 3 : 7); i++) {
        for (const [check, times] of [[false, before], [true, after]] as const) {
          const asked = shop.served.filter((p) => p === '/app-build.json').length;
          const opened = await timedOpen(context, shop, check);
          times.push(opened.ms);
          await opened.page.waitForTimeout(300);
          expect(shop.served.filter((p) => p === '/app-build.json').length - asked).toBe(check ? 1 : 0);
          await opened.page.close();
        }
      }
      console.log(`${name}, ordinary open, ${what}: ${median(before)}ms before, ${median(after)}ms after (before ${before.join(' ')}; after ${after.join(' ')})`);
      if (median(after) - median(before) > 100) over.push(what);
    }
    expect(over).toEqual([]);
    await context.close();
    await shop.stop();
  }, 300_000);

  // Once, in Chromium: it is minutes of waiting on slow links, and the shared runners are few.
  it.runIf(name === 'Chromium')('the first open after a release shows the figures as soon as it did, on every link; the new version comes where the link is good enough', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone(browser);
    await firstOnlineVisit(page, shop);
    release(shop);
    const over: string[] = [];
    for (const [what, link] of LINKS) {
      const before: number[] = [];
      const after: number[] = [];
      const news: string[] = [];
      for (let i = 0; i < 3; i++) {
        for (const [check, times] of [[false, before], [true, after]] as const) {
          // The phone as the release found it: nothing of the new build on it.
          await page.evaluate(async (build) => {
            for (const key of await caches.keys()) if (key.startsWith('bms-next-') || key === `bms-assets-${build}`) await caches.delete(key);
          }, NEXT?.build);
          shop.link = link;
          const opened = await timedOpen(context, shop, check);
          times.push(opened.ms);
          if (check) {
            const from = Date.now();
            const came = await opened.page.waitForFunction((b) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === b, NEXT?.build, { timeout: 4_000 }).then(() => true, () => false);
            if (came) await opened.page.getByText(SAVED_SALES).first().waitFor({ timeout: 30_000 });
            news.push(came ? `the new screen ${opened.ms + Date.now() - from}ms after opening` : `later, as today (${await decided(opened.page)})`);
          }
          await opened.page.close();
          shop.link = null;
        }
      }
      console.log(`${name}, first open after a release, ${what}: figures in ${median(before)}ms before, ${median(after)}ms after (before ${before.join(' ')}; after ${after.join(' ')}); new version: ${news.join(', ')}`);
      // The two share the link with the new worker's own install, so single opens differ more than an ordinary one.
      if (median(after) - median(before) > 250) over.push(what);
    }
    expect(over).toEqual([]);
    await context.close();
    await shop.stop();
  }, 300_000);
});

// The list a phone goes by, against the real production build: what the browser asks for on each screen must be in it.
describe('screen-files.json of the real build', () => {
  const DIST_FILES = JSON.parse(readFileSync(join(DIST, 'screen-files.json'), 'utf8')) as { files: string[]; always: number[]; screens: Record<string, number[]> };
  const routes = screenRoutes(readFileSync(fileURLToPath(new URL('../src/app/router.tsx', import.meta.url)), 'utf8'));
  const named = (path: string) => (DIST_FILES.screens[path] ?? []).map((n) => DIST_FILES.files[n] ?? '');

  it('names every address of the router, with files the build has', () => {
    expect(routes.length).toBeGreaterThan(100);
    expect(routes.filter((r) => !(r.path in DIST_FILES.screens)).map((r) => r.path)).toEqual([]);
    expect(routes.filter((r) => r.files.length > 0 && named(r.path).length === 0).map((r) => r.path)).toEqual([]);
    expect(DIST_FILES.files.filter((f) => !existsSync(join(DIST, f)))).toEqual([]);
  });

  it('holds every script and style the browser asks for on each screen, up to the figures on it', async () => {
    const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP *.localhost 127.0.0.1'] });
    const shop = await openShop();
    const { context } = await newPhone(browser, 'block');
    const always = DIST_FILES.always.map((n) => DIST_FILES.files[n] ?? '');
    const missing: string[] = [];
    let opened = 0;
    // Addresses with a parameter are opened with one made up; the platform's are on another host.
    const queue = routes.filter((r) => !r.path.startsWith('/platform') && r.files.length > 0).map((r) => r.path);
    const openRest = async () => {
      const path = queue.shift();
      if (path === undefined) return;
      const page = await context.newPage();
      const asked = new Set<string>();
      page.on('request', (r) => {
        const file = new URL(r.url()).pathname.slice(1);
        if (/^assets\/.*\.(js|css)$/.test(file)) asked.add(file);
      });
      await page.goto(`${shop.origin}${path.replace(/\$\w+/g, '1053')}`);
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
      // A screen may send the person to another one, whose files are that one's.
      const at = new URL(page.url()).pathname.replace(/(.)\/$/, '$1');
      const fits = (p: string) => p.split('/').length === at.split('/').length && p.split('/').every((part, i) => part.startsWith('$') || part === at.split('/')[i]);
      const listed = new Set([...always, ...named(path), ...Object.keys(DIST_FILES.screens).filter(fits).flatMap(named)]);
      const extra = [...asked].filter((f) => !listed.has(f));
      if (extra.length > 0) missing.push(`${path}${at === path ? '' : ` (ended at ${at})`}: ${extra.join(', ')}`);
      if (asked.size > 0) opened++;
      await page.close();
      await openRest();
    };
    await Promise.all([openRest(), openRest(), openRest(), openRest()]);
    console.log(`screen-files.json: ${opened} screens opened on the real build, ${missing.length} asked for a file it does not name for them`);
    expect(missing).toEqual([]);
    expect(opened).toBeGreaterThan(80);
    await browser.close();
    await shop.stop();
  }, 600_000);
});
