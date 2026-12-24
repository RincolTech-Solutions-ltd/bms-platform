import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit, type Browser, type BrowserContext, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIST, DIST_NEXT, firstOnlineVisit, newPhone, openShop, SAVED_SALES, type Shop } from './sw-shop';

// The app switches to a new version by itself when it is opened or come back to (issue #1519, ADR-088 decision 7, FR-RET-103), in real
// browsers with their real service worker and two builds: dist is saved on the phone, then dist-next (every file renamed) is what the
// server serves. No test taps Update now. Before this change the page kept the old build and only said that a new one was ready.

const LINK = '/staff/retail/sales?from=link';
const NOTICE = 'A new version is ready. It starts when you are not busy.';
/** The worker saves every file of the new build before it takes over. */
const SWITCH_MS = 45_000;
const builds = { old: '', next: '' };

const running = (page: Page, build: string, timeout = SWITCH_MS) =>
  page.waitForFunction((b) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === b, build, { timeout });
const figures = (page: Page) => page.getByText(SAVED_SALES).first().waitFor({ timeout: 30_000 });
const build = (page: Page) => page.evaluate(() => document.querySelector('meta[name="bms-build"]')?.getAttribute('content'));
const countLoads = (page: Page, seen: string[]) => page.on('domcontentloaded', () => void seen.push(page.url()));

async function open(context: BrowserContext, shop: Shop): Promise<{ page: Page; loads: string[]; ms: number }> {
  const page = await context.newPage();
  const loads: string[] = [];
  countLoads(page, loads);
  const from = Date.now();
  await page.goto(`${shop.origin}${LINK}`, { waitUntil: 'commit' });
  await figures(page);
  return { page, loads, ms: Date.now() - from };
}

/** The app goes behind another one, or comes back after `hours`. */
const see = (page: Page, state: 'hidden' | 'visible', hours = 0) =>
  page.evaluate(([v, h]) => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + h * 3_600_000;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
    document.dispatchEvent(new Event('visibilitychange'));
  }, [state, hours] as [string, number]);

/** One sale waiting on the phone for somebody else, which this app must leave as it is. */
const waitingSale = (page: Page, put: boolean) =>
  page.evaluate((write) => new Promise<number>((resolve, reject) => {
    const asked = indexedDB.open('bms-offline');
    asked.onerror = () => reject(asked.error);
    asked.onsuccess = () => {
      const tx = asked.result.transaction('outbox', write ? 'readwrite' : 'readonly');
      const store = tx.objectStore('outbox');
      if (write) store.put({ id: 'test-1519', scope: 'another-shop|another-person', state: 'queued', occurredAt: '2026-01-05T08:00:00.000Z', branchId: 'b', branchName: 'Test shop', totalMinor: 1000, lines: [], provisionalNo: 'OFF-1519', attempts: 0, nextAttemptAt: 0 });
      const count = store.count('test-1519');
      tx.oncomplete = () => { asked.result.close(); resolve(count.result); };
      tx.onabort = () => reject(tx.error);
    };
  }), put);

describe.each([
  ['Chromium', chromium, ['--host-resolver-rules=MAP *.localhost 127.0.0.1']],
  ['WebKit', webkit, []],
] as [string, BrowserType, string[]][])('opened or come back to after a release, in %s', (name, engine, args) => {
  let browser: Browser;
  beforeAll(async () => {
    if (!existsSync(join(DIST_NEXT, 'app-build.json'))) throw new Error('dist-next is missing: run BMS_BUILD_SALT=next npx vite build --outDir dist-next');
    const of = (dist: string) => (JSON.parse(readFileSync(join(dist, 'app-build.json'), 'utf8')) as { build: string }).build;
    Object.assign(builds, { old: of(DIST), next: of(DIST_NEXT) });
    browser = await engine.launch({ args });
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('opened: the new version is there by itself, once, at the same address, with a waiting sale kept; a release taken back comes the same way', async () => {
    const shop = await openShop();
    const { context, page: first } = await newPhone(browser);
    await firstOnlineVisit(first, shop);
    await waitingSale(first, true);
    await first.close();

    for (const [what, root, to] of [['the release', DIST_NEXT, builds.next], ['the release taken back', DIST, builds.old]] as const) {
      shop.root = root;
      const { page, loads, ms } = await open(context, shop);
      expect(await build(page), 'the first figures are the saved version, at once').not.toBe(to);
      const from = Date.now();
      await running(page, to);
      await figures(page);
      console.log(`${name}, opened after ${what}: figures in ${ms}ms, the new version by itself ${Date.now() - from}ms later`);
      await page.waitForTimeout(3_000);
      expect(loads).toEqual([`${shop.origin}${LINK}`, `${shop.origin}${LINK}`]);
      expect(await page.locator('#update-cover').isVisible()).toBe(false);
      expect(await page.getByText(NOTICE).count()).toBe(0);
      expect(await waitingSale(page, false)).toBe(1);
      await page.close();
    }
    expect(shop.reused, 'no refresh was sent with a used cookie').toBe(0);
    await context.close();
    await shop.stop();
  });

  it('come back to: the same; touched first: nothing reloads, and the next return brings it with no tap', async () => {
    const shop = await openShop();
    const { context, page: first } = await newPhone(browser);
    await firstOnlineVisit(first, shop);
    await first.close();
    const { page, loads } = await open(context, shop);
    await page.mouse.click(5, 300);

    shop.root = DIST_NEXT;
    await see(page, 'hidden');
    await see(page, 'visible', 9);
    await running(page, builds.next);
    await figures(page);
    expect(loads).toHaveLength(2);

    // The next release finds somebody at work: a tap, then the version arrives.
    // The release comes only after the tap: the files of this build are still saved, so it is ready within a second, and one put
    // there before the tap could be applied before it.
    await see(page, 'hidden');
    await see(page, 'visible', 9);
    await page.mouse.click(5, 300);
    shop.root = DIST;
    // The minute between two reloads is over by then.
    await page.evaluate(async () => {
      sessionStorage.removeItem('bms.staleReloadAt');
      await (await navigator.serviceWorker.getRegistration())?.update();
    });
    await page.getByText(NOTICE).waitFor({ timeout: SWITCH_MS });
    await page.waitForTimeout(4_000);
    expect(loads).toHaveLength(2);
    expect(await build(page)).toBe(builds.next);
    await see(page, 'hidden');
    await see(page, 'visible');
    await running(page, builds.old, 10_000);
    await figures(page);
    expect(loads).toHaveLength(3);
    await context.close();
    await shop.stop();
  });

  // Once, in Chromium: it waits on a slow link, and the shared runners are few.
  it.runIf(name === 'Chromium')('on 4G the first figures after a release come as soon as without the switch, and the new version within the time it is waited for', async () => {
    const shop = await openShop();
    const { context, page: first } = await newPhone(browser);
    await firstOnlineVisit(first, shop);
    await first.close();
    const times: Record<'before' | 'after', number[]> = { before: [], after: [] };
    const arrived: number[] = [];
    let now = builds.old;
    for (const arm of ['before', 'after', 'before', 'after', 'before', 'after'] as const) {
      const to = now === builds.old ? builds.next : builds.old;
      shop.root = to === builds.next ? DIST_NEXT : DIST;
      const page = await context.newPage();
      await page.goto(`${shop.origin}/healthz`);
      // The phone has nothing of the new build. "Before" is the app as it was: a reload it may not make this minute.
      await page.evaluate(async ([gone, stay]) => {
        await caches.delete(`bms-assets-${gone}`);
        if (stay) sessionStorage.setItem('bms.staleReloadAt', String(Date.now()));
      }, [to, arm === 'before'] as [string, boolean]);
      shop.link = { ms: 100, kbps: 8_000 };
      const from = Date.now();
      await page.goto(`${shop.origin}${LINK}`, { waitUntil: 'commit' });
      await figures(page);
      times[arm].push(Date.now() - from);
      if (arm === 'after') {
        await running(page, to, 90_000);
        arrived.push(Date.now() - from);
      } else await page.getByText(NOTICE).waitFor({ timeout: 60_000 });
      now = to;
      shop.link = null;
      await page.close();
    }
    const middle = (all: number[]) => [...all].sort((a, b) => a - b)[1] ?? 0;
    console.log(`4G, first open after a release: figures in ${times.before.join(' ')}ms before, ${times.after.join(' ')}ms after; the new version ${arrived.join(' ')}ms after opening`);
    expect(middle(times.after) - middle(times.before)).toBeLessThan(250);
    await context.close();
    await shop.stop();
  });
});
