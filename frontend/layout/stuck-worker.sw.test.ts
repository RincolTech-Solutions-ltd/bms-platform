import { chromium, webkit, type Browser, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { firstOnlineVisit, newPhone, openShop } from './sw-shop';

// A worker in charge through which nothing comes although the internet works (issue #1747, ADR-088 decision 15), on the real build, in Chromium
// and in WebKit, the browser of every iPhone. The worker is the real one with a fault put in when the test says so.

const FAULTS = `
let fault = '';
const never = () => new Promise(() => {});
const askServer = self.fetch.bind(self);
self.fetch = (...a) => (fault === 'its requests fail' ? Promise.reject(new TypeError('Load failed')) : askServer(...a));
for (const [on, name] of [[CacheStorage, 'open'], [CacheStorage, 'match'], [Cache, 'match']]) {
  const real = on.prototype[name];
  on.prototype[name] = function (...a) { return fault === 'its storage hangs' ? never() : real.apply(this, a); };
}
self.addEventListener('message', (event) => {
  if (!event.data || !event.data.fault) return;
  fault = event.data.fault;
  event.ports[0].postMessage('ok');
});
`;
const home = (page: Page) => page.getByRole('heading', { name: 'Home', level: 1 }).waitFor({ timeout: 60_000 });

describe.each([
  ['Chromium', chromium, ['--host-resolver-rules=MAP *.localhost 127.0.0.1']],
  ['WebKit', webkit, []],
] as [string, BrowserType, string[]][])('a worker that is stuck, in %s', (name, engine, args) => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await engine.launch({ args });
  });
  afterAll(async () => {
    await browser?.close();
  });

  it.each(['its storage hangs', 'its requests fail'])('%s: Home opens by itself, and nothing that is saved goes', async (fault) => {
    const shop = await openShop();
    shop.nextWorker = FAULTS;
    const { context, page } = await newPhone(browser);
    await firstOnlineVisit(page, shop);
    // The one file it misses is Home's own.
    await page.evaluate(async () => {
      for (const cache of await caches.keys()) {
        const own = await caches.open(cache);
        for (const file of await own.keys()) if (/\/assets\/home-/.test(file.url)) await own.delete(file);
      }
      localStorage.setItem('test-1747', 'kept');
    });
    const told: Record<string, unknown>[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/api/v1/app/lost-file')) told.push(request.postDataJSON() as Record<string, unknown>);
    });
    let loads = 0;
    page.on('domcontentloaded', () => void loads++);
    await page.evaluate(
      (what) =>
        new Promise((done) => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = done;
          navigator.serviceWorker.controller!.postMessage({ fault: what }, [port2]);
        }),
      fault,
    );
    const from = Date.now();
    await page.getByRole('link', { name: 'Home', exact: true }).first().click();
    await home(page);
    console.log(`${name}, ${fault}: Home after ${Date.now() - from} ms, ${loads} page loads, told ${JSON.stringify(told)}`);
    expect(loads).toBeLessThanOrEqual(1);
    if (fault === 'its requests fail') expect(told).toMatchObject([{ status: 0, worker: true, around: 'helped' }]);
    expect(await page.evaluate(async () => [localStorage.getItem('test-1747'), Boolean(await navigator.serviceWorker.getRegistration())])).toEqual(['kept', true]);
    await context.close();
    await shop.stop();
  });
});
