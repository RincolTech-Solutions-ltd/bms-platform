import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { banner, coldOpen, dataOff, DIST_NEXT, firstOnlineVisit, newPhone, OPEN_MS, openShop, SAVED_SALES, workerSettled } from './sw-shop';

// The installed app opened with the data off (issue #1053, the pilot shop's owner's second offline report, ADR-150, NFR-OFF-01,
// FR-RET-104). The layout harness of issue #1032 (offline-start.layout.test.ts) has no service worker, so it never proved
// what the shop's phone does: a cold start of the shell itself with no network. Here the production build (dist/, from
// npm run build) is served exactly as the web container's Caddyfile serves it (hashed files immutable or 404, every other
// path index.html, no-cache), the real generated service worker registers and installs, and then the network goes away
// for real: the server stops and the browser context goes offline. Each cold start must show the app on the profile saved
// on the phone (ADR-146), never Chrome's own error page. The backend is a fake on the same server, answering what the
// first online visit reads; every id, name and amount is invented.

const HELP = fileURLToPath(new URL('../public/help/', import.meta.url));

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ args: ['--host-resolver-rules=MAP *.localhost 127.0.0.1'] });
});

afterAll(async () => {
  await browser?.close();
});

describe('the installed app opened with the data off, through its real service worker (issue #1053)', () => {
  it('after one online visit: a reload, the manifest start_url and a deep route each open the app on the saved profile', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone(browser);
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
    await page.getByRole('heading', { name: 'Sell', level: 1 }).waitFor({ timeout: OPEN_MS });
    console.log(`(c) deep route offline: the Sell screen in ${Date.now() - sell}ms`);

    // Issue #1623: the list of what is new is among what is saved, with nothing asked of the network.
    await coldOpen(page, '(c) deep route /staff/whats-new', () => page.goto(`${shop.origin}/staff/whats-new`), worker);
    await page.getByRole('heading', { name: 'What is new', level: 1 }).waitFor({ timeout: OPEN_MS });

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
    const { context, page } = await newPhone(browser);
    const worker = await firstOnlineVisit(page, shop);
    console.log(`dropped during the install: /help/${picture} (${shop.served.filter((p) => p === `/help/${picture}`).length} request(s) for it)`);
    await dataOff(context, shop);
    await coldOpen(page, 'cold start after a dropped file', () => page.goto(`${shop.origin}/staff/retail/sales`), worker);
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: OPEN_MS });
    await banner(page).waitFor({ timeout: OPEN_MS });
    await context.close();
  });

  it("the first visit loses the worker's own code: no empty worker stays, and the next opening saves the app (#1687)", async () => {
    const shop = await openShop((path) => path.includes('/offline-worker-'));
    const { context, page } = await newPhone(browser);
    // It opens the app three times and waits until More says that the app is saved.
    const worker = await firstOnlineVisit(page, shop);
    expect(shop.served.filter((path) => path.includes('/offline-worker-')).length).toBeGreaterThan(1);
    await dataOff(context, shop);
    await coldOpen(page, "cold start after the worker's own code was lost once", () => page.goto(`${shop.origin}/staff/retail/sales`), worker);
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: OPEN_MS });
    await context.close();
  });

  it('the cache storage cleared while the worker stays registered: a plain page from the worker itself, never the browser error', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone(browser);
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
    const { context, page } = await newPhone(browser);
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
    await page.getByRole('heading', { name: 'Sell', level: 1 }).waitFor({ timeout: OPEN_MS });
    await context.close();
  });

  it('a deploy whose install the data cuts off: the new build never takes over half saved, and Sell still opens offline', async () => {
    if (!existsSync(join(DIST_NEXT, 'sw.js'))) throw new Error('dist-next/sw.js is missing: run BMS_BUILD_SALT=next npx vite build --outDir dist-next');
    const shop = await openShop();
    const { context, page } = await newPhone(browser);
    const worker = await firstOnlineVisit(page, shop);
    // The deploy: everything of the next build arrives but its Sell screen's file, which never does (the data goes off a few
    // seconds in, review of #1054). Only that file and the packs hang (one of them holds it, issue #1541), so the rest of the install ends.
    const sell = /^\/assets\/sale-[A-Za-z0-9_-]+-next\.js$/;
    shop.hang = (p) => sell.test(p) || p.startsWith('/assets/offline-pack-');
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
    await page.getByRole('heading', { name: 'Sell', level: 1 }).waitFor({ timeout: OPEN_MS });
    console.log(`a deploy cut off mid-install: Sell opened offline on the build already saved (${await workerSettled(page, 5_000)})`);
    await context.close();
  });

  it('a deploy with the network on: the new build is saved before it takes over, More says yes for it, and it opens offline', async () => {
    if (!existsSync(join(DIST_NEXT, 'sw.js'))) throw new Error('dist-next/sw.js is missing: run BMS_BUILD_SALT=next npx vite build --outDir dist-next');
    const shop = await openShop();
    const { context, page } = await newPhone(browser);
    const worker = await firstOnlineVisit(page, shop);
    // Somebody is at work: an app opened and not touched would start the new version by itself (issue #1519).
    await page.mouse.click(5, 300);
    shop.root = DIST_NEXT;
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration())?.update();
    });
    await page.getByText('A new version is ready. It starts when you are not busy.').waitFor({ timeout: 90_000 });
    await page.goto(`${shop.origin}/staff/more`);
    await page.getByText(/^Ready for offline: yes, saved today at \d\d:\d\d\.$/).waitFor({ timeout: 90_000 });
    const packs = shop.served.filter((p) => p.startsWith('/assets/offline-pack-')).length;
    const single = shop.served.filter((p) => p.endsWith('-next.js')).length;
    await dataOff(context, shop);
    await coldOpen(page, 'Sell on the new build', () => page.goto(`${shop.origin}/staff/retail/sale`), worker);
    await page.getByRole('heading', { name: 'Sell', level: 1 }).waitFor({ timeout: OPEN_MS });
    const scripts = await page.evaluate(() => [...document.querySelectorAll('script[src]')].map((s) => s.getAttribute('src') ?? ''));
    expect(scripts.some((src) => src.endsWith('-next.js')), `the page runs the new build: ${scripts.join(', ')}`).toBe(true);
    console.log(`a deploy with the network on: ${packs} packs and ${single} single files fetched since the first visit; Sell opened offline on it`);
    await context.close();
  });

  it('a new version ready, then the link stops answering and the person leaves and comes back: nothing reloads, and a reopen opens the app', async () => {
    const shop = await openShop();
    const { context, page } = await newPhone(browser);
    const worker = await firstOnlineVisit(page, shop);
    await page.goto(`${shop.origin}/staff/retail/sales`);
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: 30_000 });
    // Somebody is at work: an app opened and not touched would start the new version by itself (issue #1519).
    await page.mouse.click(5, 300);
    // A deploy: the next build's worker installs and takes over, and the app says a new version is ready (ADR-088).
    shop.root = DIST_NEXT;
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
    const { context, page } = await newPhone(browser);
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
    const { context, page } = await newPhone(browser, 'block');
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
