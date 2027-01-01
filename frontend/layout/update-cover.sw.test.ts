import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit, type Browser, type BrowserContext, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIST_NEXT, firstOnlineVisit, newPhone, openShop, SAVED_SALES, type Shop } from './sw-shop';

// From the first moment of an update to the first screen the person sees something moving and true words (issue #1622, ADR-088 decision 10),
// in Chromium and in WebKit, the browser of every iPhone: the app stored on a phone on a slow line, a browser with no service worker, and the
// internet gone halfway. Two real builds: dist runs, dist-next is what the server serves.

const LINK = '/staff/retail/sales';
const SEEN = 'test-1622-seen';
/** What stands on the page: 'cover' the one of the page that loads, 'screen' the app's own, else what is under them. */
interface Look { build: string; shows: string; bar: boolean; words: string }

/** Notes every change of what the person sees, kept over the reload. */
const keepSeen = (context: BrowserContext) =>
  context.addInitScript((key) => {
    let last = '';
    const shown = (el: Element | null) => !!el && (el as HTMLElement).offsetWidth > 0 && getComputedStyle(el).display !== 'none';
    const look = () => {
      if (document.body) {
        const own = document.querySelector('.update-cover-on');
        const cover = own ?? document.querySelector('#update-cover');
        const covered = shown(cover);
        const root = document.getElementById('root');
        const shows = covered ? (own ? 'screen' : 'cover') : root?.querySelector('.brand-loader') ? 'loading' : root?.textContent?.trim() ? 'page' : 'nothing';
        const now = {
          build: document.querySelector('meta[name="bms-build"]')?.getAttribute('content') ?? '',
          shows,
          bar: covered && shown(cover!.querySelector('.update-bar')),
          words: covered ? [...cover!.querySelectorAll('p:not(.visually-hidden)')].filter(shown).map((p) => p.textContent).join(' | ') : '',
        };
        const text = JSON.stringify(now);
        if (text !== last) sessionStorage.setItem(key, JSON.stringify([...(JSON.parse(sessionStorage.getItem(key) ?? '[]') as unknown[]), now]));
        last = text;
      }
      setTimeout(look, 25);
    };
    look();
  }, SEEN);

const seen = async (page: Page, build: string): Promise<Look[]> =>
  (JSON.parse((await page.evaluate((key) => sessionStorage.getItem(key), SEEN)) ?? '[]') as Look[]).filter((look) => look.build === build);
/** What the page, its workers and the server were doing, for a wait that ran out (issue #1687): the time alone says nothing. */
const stateOf = async (page: Page, shop: Shop) => {
  const now = await Promise.race([
    page.evaluate(async () => {
      const reg = await navigator.serviceWorker?.getRegistration();
      const build = (worker: ServiceWorker | null | undefined) =>
        worker &&
        new Promise<string>((done) => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = (event: MessageEvent<string>) => done(`${worker.state}, of build ${event.data}`);
          setTimeout(() => done(`${worker.state}, and says nothing`), 1_000);
          worker.postMessage({ type: 'BMS_WHICH_BUILD' }, [port2]);
        });
      // Only what can be seen: a cover that is hidden gives all its words, also those that are not true.
      const cover = document.querySelector<HTMLElement>('.update-cover-on') ?? document.querySelector<HTMLElement>('#update-cover');
      const kept: Record<string, number> = {};
      for (const name of await caches.keys()) kept[name] = (await (await caches.open(name)).keys()).length;
      return {
        build: document.querySelector('meta[name="bms-build"]')?.getAttribute('content'),
        online: navigator.onLine,
        cover: cover && getComputedStyle(cover).display !== 'none' ? cover.innerText : '(none)',
        under: (document.getElementById('root')?.innerText || '(nothing)').slice(0, 100),
        installing: await build(reg?.installing),
        waiting: await build(reg?.waiting),
        active: await build(reg?.active),
        kept,
      };
    }),
    new Promise<string>((done) => setTimeout(() => done('the page did not answer'), 8_000)),
  ]).catch((e: unknown) => String(e));
  return `The page: ${JSON.stringify(now)}. The last files asked of the server: ${shop.served.filter((path) => !path.startsWith('/api/')).slice(-15).join(' ')}`;
};
const running = (page: Page, build: string, shop: Shop, ms = 90_000) =>
  page.waitForFunction((b) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === b, build, { timeout: ms }).catch(async (e: unknown) => {
    throw new Error(`the new version was not on the page within ${ms} ms. ${await stateOf(page, shop)}`, { cause: e });
  });
const said = (page: Page, words: string) => page.locator('#update-cover').getByText(words).waitFor({ state: 'visible', timeout: 30_000 });
const figures = (page: Page) => page.getByText(SAVED_SALES).first().waitFor({ timeout: 45_000 });

describe.each([
  ['Chromium', chromium, ['--host-resolver-rules=MAP *.localhost 127.0.0.1']],
  ['WebKit', webkit, []],
] as [string, BrowserType, string[]][])('the cover of an update until a screen is there, in %s', (name, engine, args) => {
  let browser: Browser;
  let next = '';
  beforeAll(async () => {
    if (!existsSync(join(DIST_NEXT, 'app-build.json'))) throw new Error('dist-next is missing: run BMS_BUILD_SALT=next npx vite build --outDir dist-next');
    next = (JSON.parse(readFileSync(join(DIST_NEXT, 'app-build.json'), 'utf8')) as { build: string }).build;
    browser = await engine.launch({ args });
  });
  afterAll(async () => {
    await browser?.close();
  });

  /** After the reload: the cover first, moving and with its words, then the screen, and never again anything else. */
  const calm = async (page: Page) => {
    await page.waitForTimeout(1_000);
    const looks = await seen(page, next);
    const told = `${name}: ${looks.map((l) => `${l.shows}${l.words && ` [${l.words}]`}`).join(', ')}`;
    console.log(told);
    expect(looks[0]?.shows, told).toBe('cover');
    const covers = looks.filter((look) => look.shows === 'cover');
    for (const look of covers) expect([look.bar, look.words.startsWith('Updating the app | Opening the new version')], told).toEqual([true, true]);
    expect(looks.map((look) => look.shows).slice(covers.length), told).toEqual(['page']);
  };

  it('the app stored on the phone, on a slow line: its files come from the phone, and nothing else is asked for before the figures', async () => {
    const shop = await openShop();
    const { context, page: first } = await newPhone(browser);
    await firstOnlineVisit(first, shop);
    await first.close();
    await keepSeen(context);
    shop.root = DIST_NEXT;
    shop.tooOld = 1;
    // What the new worker needs comes fast; from the reload on the line is slow, for the session and the profile most of all.
    shop.slow = (path) => (path === '/index.html' ? 1_500 : 0);
    const page = await context.newPage();
    await page.goto(`${shop.origin}${LINK}`, { waitUntil: 'commit' });
    await page.getByRole('alertdialog', { name: 'Updating the app' }).waitFor({ timeout: 30_000 });
    shop.slow = (path) => (path === '/api/v1/auth/refresh' || path === '/api/v1/me' ? 1_700 : 0);
    await running(page, next, shop);
    const since = shop.served.length;
    await figures(page);
    // But for the font of the page itself, whose name changes with every build only in this test, and the browser's own check of the worker.
    const files = shop.served.slice(since).filter((path) => /^\/(assets|help)\//.test(path) && !/open-sans-latin-wght|offline-worker-/.test(path));
    expect(files, 'files asked for between the reload and the figures').toEqual([]);
    await calm(page);
    // What no staff screen needs still comes, once the page is quiet.
    await expect.poll(() => shop.served.slice(since).filter((path) => path.endsWith('.woff2')).length, { timeout: 30_000 }).toBeGreaterThan(0);
    await context.close();
    await shop.stop();
  });

  /** A phone whose browser has no service worker (Chrome on an iPhone), with this app open. */
  const noWorker = async (): Promise<{ shop: Shop; context: BrowserContext; page: Page }> => {
    const shop = await openShop();
    const { context, page } = await newPhone(browser, 'block');
    await context.addInitScript(() => void Reflect.deleteProperty(Navigator.prototype, 'serviceWorker'));
    await keepSeen(context);
    await firstOnlineVisit(page, shop, false);
    shop.root = DIST_NEXT;
    return { shop, context, page };
  };

  it('no service worker: the cover is painted before the stylesheet and the script are here, and says that the internet is slow', async () => {
    const { shop, context, page } = await noWorker();
    shop.slow = (path) => (/^\/assets\/index-.*\.css$/.test(path) ? 12_000 : 0);
    // Come back to after a night: the app loads itself again (#1425).
    await page.evaluate(() => {
      const now = Date.now.bind(Date);
      const see = (state: string) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
        document.dispatchEvent(new Event('visibilitychange'));
      };
      see('hidden');
      Date.now = () => now() + 9 * 3_600_000;
      see('visible');
    });
    await page.locator('.update-cover-on').getByText('Opening the new version').waitFor({ timeout: 15_000 });
    await running(page, next, shop);
    await said(page, 'Opening the new version');
    // The first paint, by the browser's own word, with the stylesheet still seconds away.
    const paint = await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint')[0]?.startTime, undefined, { timeout: 8_000 });
    expect(await paint.jsonValue()).toBeLessThan(6_000);
    expect(await page.evaluate(() => [...document.styleSheets].some((sheet) => sheet.href?.includes('/assets/')))).toBe(false);
    // Nor does the app draw itself bare meanwhile: WebKit runs its script before that stylesheet is here.
    expect(await page.locator('#root').textContent()).toBe('');
    await said(page, 'This is taking longer than usual. Keep waiting, or tap Open again.');
    shop.slow = () => 0;
    await figures(page);
    await calm(page);
    await context.close();
    await shop.stop();
  });

  it('no service worker, and the internet goes halfway: it says so, and goes on by itself when it is back', async () => {
    const { shop, context, page } = await noWorker();
    shop.hang = (path) => /^\/assets\/index-.*\.js$/.test(path);
    // Refreshed by hand: another build than the last one comes, so the cover is there too.
    await page.reload({ waitUntil: 'commit' });
    await running(page, next, shop);
    await said(page, 'Opening the new version');
    await context.setOffline(true);
    shop.cut();
    await said(page, 'No internet. The update goes on when the internet is back.');
    shop.hang = () => false;
    await context.setOffline(false);
    await figures(page);
    await calm(page);
    await context.close();
    await shop.stop();
  });

  it('the app stored on the phone, and the internet goes while it is saved: it says so, and ends on the new version', async () => {
    const shop = await openShop();
    const { context, page: first } = await newPhone(browser);
    await firstOnlineVisit(first, shop);
    await first.close();
    await keepSeen(context);
    shop.root = DIST_NEXT;
    shop.tooOld = 1;
    shop.hang = (path) => path.startsWith('/assets/') && !path.includes('/offline-worker-');
    const page = await context.newPage();
    await page.goto(`${shop.origin}${LINK}`, { waitUntil: 'commit' });
    const screen = page.getByRole('alertdialog', { name: 'Updating the app' });
    await screen.waitFor({ timeout: 30_000 });
    await context.setOffline(true);
    shop.cut();
    await screen.getByText('No internet. The update goes on when the internet is back.').first().waitFor({ timeout: 15_000 });
    shop.hang = () => false;
    await context.setOffline(false);
    await running(page, next, shop);
    await figures(page);
    await calm(page);
    await context.close();
    await shop.stop();
  });

  // Issue #1687. While a worker installs Chrome runs three of its requests at a time, and one that is not over keeps its place.
  const tooOld = async () => {
    const shop = await openShop();
    const { context, page: first } = await newPhone(browser);
    await firstOnlineVisit(first, shop);
    await first.close();
    const page = await context.newPage();
    // Only now, with no wait before the test puts its fault in: the browser looks for a new worker by itself, also as a tab opens.
    shop.root = DIST_NEXT;
    shop.tooOld = 1;
    const opened = () => page.goto(`${shop.origin}${LINK}`, { waitUntil: 'commit' });
    const end = async () => {
      await context.close();
      await shop.stop();
    };
    return { shop, context, page, opened, end };
  };
  /** A file of the new build by itself: what the new worker asks for when a pack did not come. */
  const ofNext = (path: string) => path.startsWith('/assets/') && path.includes('-next.') && !path.includes('/offline-');

  it('the internet goes before the new worker has its own code, and comes back: no empty worker stays, and it ends on the new version', async () => {
    const { shop, context, page, opened, end } = await tooOld();
    let asked = 0;
    shop.hang = (path) => path.includes('/offline-worker-') && ++asked === 1;
    await opened();
    const screen = page.getByRole('alertdialog', { name: 'Updating the app' });
    await screen.waitFor({ timeout: 30_000 });
    await expect.poll(() => asked, { timeout: 15_000 }).toBe(1);
    await context.setOffline(true);
    shop.cut();
    await context.setOffline(false);
    await running(page, next, shop, 30_000);
    await figures(page);
    await end();
  });

  it('three failed answers while the new version is saved, with the internet there all along: it ends on the new version', async () => {
    const { shop, page, opened, end } = await tooOld();
    let failed = 0;
    shop.trouble = (path) => (path.includes('/offline-pack-') && failed < 3 ? (failed++, 'lost') : null);
    await opened();
    await running(page, next, shop, 45_000);
    expect(failed).toBe(3);
    await figures(page);
    await end();
  });

  it('three requests on a dead line that never answers: they are given up, and it ends on the new version', async () => {
    const { shop, page, opened, end } = await tooOld();
    let silent = 0;
    // The packs come broken, so the files are asked for one by one.
    shop.trouble = (path) => (path.includes('/offline-pack-') ? 'spoilt' : null);
    shop.hang = (path) => ofNext(path) && silent < 3 && silent++ >= 0;
    await opened();
    await running(page, next, shop, 45_000);
    expect(silent).toBe(3);
    await figures(page);
    await end();
  });

  it.each([5_000, 10_000])('the server away for %i ms while the new version is saved: it ends on the new version by itself (#1705)', async (ms) => {
    const { shop, page, opened, end } = await tooOld();
    let since = 0;
    // The packs come broken, so the files are asked for one by one; the server goes with the 50th.
    let asked = 0;
    shop.trouble = (path) => (path.includes('/offline-pack-') ? 'spoilt' : null);
    shop.hang = (path) => {
      if (ofNext(path) && ++asked === 50) since = Date.now();
      return false;
    };
    shop.away = () => since > 0 && Date.now() - since < ms;
    await opened();
    await running(page, next, shop, 60_000);
    expect(since).toBeGreaterThan(0);
    await figures(page);
    await end();
  });

  it.each([100, 3_000, 9_000])('files lost while the internet was away, %i ms into the saving, which fails once it is back: it starts again by itself', async (moment) => {
    const { shop, context, page, opened, end } = await tooOld();
    // One file fails for good in the first saving, whose last file comes only when the internet is back.
    let gone = true;
    let held: string | null = null;
    let answer = false;
    shop.trouble = (path) => (path.includes('/offline-pack-') ? 'spoilt' : gone && ofNext(path) && path.includes('/route-') ? 'lost' : null);
    shop.slow = (path) => (gone && ofNext(path) && path !== held && held === null && !answer ? ((held = path), 14_000) : 0);
    await opened();
    const screen = page.getByRole('alertdialog', { name: 'Updating the app' });
    await screen.waitFor({ timeout: 30_000 });
    await expect.poll(() => held, { timeout: 15_000 }).not.toBeNull();
    await page.waitForTimeout(moment);
    await context.setOffline(true);
    await screen.getByText('No internet. The update goes on when the internet is back.').first().waitFor({ timeout: 15_000 });
    gone = false;
    answer = true;
    await context.setOffline(false);
    await running(page, next, shop, 60_000);
    await figures(page);
    await end();
  });
});
