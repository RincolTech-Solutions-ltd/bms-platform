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
/** The first figures and the build that shows them, read in one step inside the page: asked for one after the other, the switch can come between. */
const firstFigures = (page: Page) =>
  page.evaluate((said) => new Promise<string | null>((resolve, reject) => {
    const until = performance.now() + 30_000;
    const look = () => {
      if (document.body?.innerText.includes(said)) resolve(document.querySelector('meta[name="bms-build"]')?.getAttribute('content') ?? null);
      else if (performance.now() > until) reject(new Error(`no ${said} on the page in 30 s`));
      else setTimeout(look, 20);
    };
    look();
  }), SAVED_SALES);
const countLoads = (page: Page, seen: string[]) => page.on('domcontentloaded', () => void seen.push(page.url()));

/** What the page saw, kept across its reloads: the browser's own events, and at each what the app had to go by. Printed when a wait fails. */
const DIARY = 'test-1519-diary';
const keepDiary = (context: BrowserContext) =>
  context.addInitScript((key) => {
    const note = (what: string) => {
      try {
        const cover = document.querySelector('.update-cover-on') ? ' cover' : '';
        const line = `${new Date(performance.timeOrigin + performance.now()).toISOString().slice(14, 23)} ${what}${cover}${document.querySelector('.toast') ? ' notice' : ''} claim=${sessionStorage.getItem('bms.staleReloadAt') ?? 'none'}`;
        sessionStorage.setItem(key, `${sessionStorage.getItem(key) ?? ''}${line}\n`);
      } catch {
        // No storage: no diary.
      }
    };
    note('page starts');
    for (const type of ['pageshow', 'pagehide', 'focus']) window.addEventListener(type, () => note(type));
    document.addEventListener('visibilitychange', () => note(`visibilitychange ${document.visibilityState}`));
    document.addEventListener('pointerdown', () => note('touch'));
    const workers = navigator.serviceWorker;
    workers?.addEventListener('controllerchange', () => note('controllerchange'));
    workers?.addEventListener('message', (e) => note(`message ${JSON.stringify(e.data)}`));
    void workers?.ready.then((reg) => {
      note('worker ready');
      reg.addEventListener('updatefound', () => {
        const next = reg.installing;
        note('updatefound');
        next?.addEventListener('statechange', () => note(`new worker ${next.state}`));
      });
    });
  }, DIARY);

/** The state the app decides by, each part asked for with a limit: a browser that hangs must still leave a report. */
async function report(page: Page, shop: Shop, since: number): Promise<string> {
  const within = <T,>(asked: Promise<T>) =>
    Promise.race([asked, new Promise<string>((done) => setTimeout(() => done('no answer in 5 s'), 5_000))]).catch((e: unknown) => String(e));
  const parts = {
    build: await within(build(page).then((b) => (b === builds.old ? 'old' : 'next'))),
    diary: await within(page.evaluate((key) => sessionStorage.getItem(key), DIARY)),
    workers: await within(page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      return `installing ${reg?.installing?.state} waiting ${reg?.waiting?.state} active ${reg?.active?.state} controller ${navigator.serviceWorker.controller?.state}`;
    })),
    saved: await within(page.evaluate(async () => JSON.stringify([await caches.keys(), await (await caches.match('/__bms-offline-ready'))?.json()]))),
    focus: await within(page.evaluate(() => `${document.activeElement?.tagName} ${(document.activeElement as HTMLInputElement | null)?.value ?? ''}`)),
    served: shop.served.slice(since).filter((path) => !path.startsWith('/assets/')).join(' '),
  };
  return Object.entries(parts).map(([part, said]) => `${part}: ${said}`).join('\n');
}

/** Runs one step; a failure says what the page saw. */
async function step<T>(what: string, page: Page, shop: Shop, since: number, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    throw new Error(`${what}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}\n${await report(page, shop, since)}`);
  }
}

async function open(context: BrowserContext, shop: Shop): Promise<{ page: Page; loads: string[]; ms: number; shown: string | null }> {
  const page = await context.newPage();
  const loads: string[] = [];
  countLoads(page, loads);
  const from = Date.now();
  await page.goto(`${shop.origin}${LINK}`, { waitUntil: 'commit' });
  const shown = await firstFigures(page);
  return { page, loads, ms: Date.now() - from, shown };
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
      const { page, loads, ms, shown } = await open(context, shop);
      expect(shown, 'the first figures are the saved version, at once').toBe(to === builds.next ? builds.old : builds.next);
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
    await keepDiary(context);
    await firstOnlineVisit(first, shop);
    await first.close();
    const { page, loads } = await open(context, shop);
    await page.mouse.click(5, 300);

    let since = shop.served.length;
    shop.root = DIST_NEXT;
    await see(page, 'hidden');
    await see(page, 'visible', 9);
    await step('the first return', page, shop, since, () => running(page, builds.next));
    await figures(page);
    expect(loads).toHaveLength(2);

    // The next release finds somebody at work: a tap, then the version arrives.
    // The release comes only after the tap: the files of this build are still saved, so it is ready within a second, and one put
    // there before the tap could be applied before it.
    await see(page, 'hidden');
    await see(page, 'visible', 9);
    await page.mouse.click(5, 300);
    since = shop.served.length;
    shop.root = DIST;
    // The minute between two reloads is over by then. The browser is asked and not waited for: what counts is what the person sees.
    await page.evaluate(() => {
      sessionStorage.removeItem('bms.staleReloadAt');
      void navigator.serviceWorker.getRegistration().then((reg) => reg?.update()).catch(() => undefined);
    });
    await step('the release at work', page, shop, since, () => page.getByText(NOTICE).waitFor({ timeout: SWITCH_MS }));
    await page.waitForTimeout(4_000);
    expect(loads).toHaveLength(2);
    expect(await build(page)).toBe(builds.next);
    await see(page, 'hidden');
    await see(page, 'visible');
    await step('the return after it', page, shop, since, () => running(page, builds.old, 10_000));
    await figures(page);
    expect(loads).toHaveLength(3);
    await context.close();
    await shop.stop();
  });

  // While a release switches, the old and the new web container both answer (ADR-083). Before #1541 the old one's sw.js with the new one's
  // offline-build.js made one worker, and sw.js of the new one then a second of the same build, with a second notice.
  it.runIf(name === 'Chromium')('a release with both web servers answering: one switch, no notice, and never back', async () => {
    const shop = await openShop();
    const { context, page: first } = await newPhone(browser);
    await keepDiary(context);
    await firstOnlineVisit(first, shop);
    await first.close();
    const ask = (page: Page) => page.evaluate(() => navigator.serviceWorker.getRegistration().then((reg) => reg?.update()).then(() => undefined, () => undefined));

    // The check gets the old sw.js; every other file is the new server's already.
    shop.root = DIST_NEXT;
    shop.other = (path) => path === '/sw.js';
    const since = shop.served.length;
    const { page, loads } = await open(context, shop);
    await ask(page);
    await page.waitForTimeout(6_000);
    expect(await build(page), 'half a release is none').toBe(builds.old);
    expect(loads).toHaveLength(1);

    // The next one gets the new sw.js, and the page is still the old server's the first two times.
    let old = 2;
    shop.other = (path) => path === '/index.html' && old-- > 0;
    void ask(page);
    await step('the release', page, shop, since, () => running(page, builds.next));
    await figures(page);

    // The new page's own check gets the old sw.js once more; the servers take turns for the rest.
    let turn = 0;
    shop.other = (path) => path === '/sw.js' || (!path.startsWith('/assets/') && turn++ % 2 === 0);
    void ask(page);
    await page.waitForTimeout(12_000);
    expect(await build(page)).toBe(builds.next);
    expect(loads).toHaveLength(2);
    expect(await page.getByText(NOTICE).count()).toBe(0);

    // Another worker of the very same build takes over: nothing to say.
    shop.other = () => false;
    shop.nextWorker = '// the same build, another worker (issue #1541 test)';
    const took = page.evaluate(() => new Promise<void>((done) => navigator.serviceWorker.addEventListener('controllerchange', () => done(), { once: true })));
    void ask(page);
    await step('the same build again', page, shop, since, () => took);
    await page.waitForTimeout(4_000);
    expect(await page.getByText(NOTICE).count()).toBe(0);
    expect(loads).toHaveLength(2);
    await context.close();
    await shop.stop();
  });

  // Once, in Chromium: it waits on a slow link, and the shared runners are few.
  it.runIf(name === 'Chromium')('on 4G the first figures after a release come as soon as on a day with nothing new, and the new version within the time it is waited for', async () => {
    const shop = await openShop();
    const { context, page: first } = await newPhone(browser);
    await firstOnlineVisit(first, shop);
    await first.close();
    const times: Record<'before' | 'after', number[]> = { before: [], after: [] };
    const arrived: number[] = [];
    const asked: string[] = [];
    let now = builds.old;
    for (const arm of ['before', 'after', 'before', 'after', 'before', 'after'] as const) {
      // "Before" opens the build that is already on the phone, with nothing new on the server: the app on any ordinary day.
      const to = arm === 'before' ? now : now === builds.old ? builds.next : builds.old;
      shop.root = to === builds.next ? DIST_NEXT : DIST;
      const page = await context.newPage();
      await page.goto(`${shop.origin}/healthz`);
      // The phone has nothing of the new build.
      if (arm === 'after') await page.evaluate((gone) => caches.delete(`bms-assets-${gone}`), to);
      shop.link = { ms: 100, kbps: 8_000 };
      const since = shop.served.length;
      const from = Date.now();
      await page.goto(`${shop.origin}${LINK}`, { waitUntil: 'commit' });
      await figures(page);
      times[arm].push(Date.now() - from);
      if (arm === 'after') {
        await running(page, to, 90_000);
        arrived.push(Date.now() - from);
        const files = shop.served.slice(since).filter((path) => path.startsWith('/assets/'));
        const packs = files.filter((path) => path.startsWith('/assets/offline-pack-')).length;
        asked.push(`${packs} packs and ${files.length - packs} other files`);
        // Before #1541 every file of the build was a question of its own, about 350 of them.
        expect(files.length, 'files asked for until the new version is there').toBeLessThan(120);
      }
      now = to;
      shop.link = null;
      await page.close();
    }
    const middle = (all: number[]) => [...all].sort((a, b) => a - b)[1] ?? 0;
    console.log(`4G, first figures: ${times.before.join(' ')}ms with nothing new, ${times.after.join(' ')}ms with a release; the new version ${arrived.join(' ')}ms after opening, with ${asked.join(', ')}`);
    // How fast it is shows in the line above and in the number of files asked for; a shared runner's clock only rules out the hopeless.
    // The first is a new release; the later ones go back to a build this phone had, which first asks the server for five seconds.
    expect(arrived[0]).toBeLessThan(45_000);
    expect(middle(times.after) - middle(times.before)).toBeLessThan(250);
    await context.close();
    await shop.stop();
  });
});
