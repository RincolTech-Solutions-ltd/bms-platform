import { chromium, webkit, type Browser, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { firstOnlineVisit, newPhone, openShop } from './sw-shop';

// A worker in charge through which nothing comes although the internet works (issue #1747, ADR-088 decisions 15 and 16), on the real build, in Chromium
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
// The browser of the tests shows no notices: what the worker would show is noted.
self.registration.showNotification = async (title) => (await caches.open('test-notices')).put('/' + title, new Response(''));
self.addEventListener('message', (event) => {
  if (!event.data || !event.data.fault) return;
  fault = event.data.fault;
  event.ports[0].postMessage('ok');
  const busy = { 'it answers nothing': Infinity, 'it is busy for 3 seconds': 3_000, 'it answers nothing for 25 seconds': 25_000 }[fault];
  if (busy) setTimeout(() => { for (const from = Date.now(); Date.now() - from < busy; ) {} }, 50);
});
`;
const put = (page: Page, fault: string) =>
  page.evaluate(
    (what) =>
      new Promise((done) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = done;
        navigator.serviceWorker.controller!.postMessage({ fault: what }, [port2]);
      }),
    fault,
  );
/** Home's own file goes from the phone, so it has to come through the worker. */
const loseHome = (page: Page) =>
  page.evaluate(async () => {
    for (const cache of await caches.keys()) {
      const own = await caches.open(cache);
      for (const file of await own.keys()) if (/\/assets\/home-/.test(file.url)) await own.delete(file);
    }
  });
/** Starts a send of the page; how it ended is noted on the phone. */
const sends = (page: Page) => (n: number) =>
  page.evaluate((at) => {
    const said = (word: string) => localStorage.setItem(`test-send-${at}`, word);
    void fetch(`/api/v1/test-send-${at}`, { method: 'POST', body: '{}' }).then(() => said('answered'), () => said('failed'));
  }, n);
/** The address of the script in charge: one with a question mark is a new worker in the place of a dead one. */
const script = (page: Page) => page.evaluate(() => new URL(navigator.serviceWorker.controller!.scriptURL).pathname + new URL(navigator.serviceWorker.controller!.scriptURL).search);
const toHome = (page: Page) => page.getByRole('link', { name: 'Home', exact: true }).first().click();
const home = (page: Page, timeout = 60_000) => page.getByRole('heading', { name: 'Home', level: 1 }).waitFor({ timeout });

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
    await loseHome(page);
    await page.evaluate(() => localStorage.setItem('test-1747', 'kept'));
    const told: Record<string, unknown>[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/api/v1/app/lost-file')) told.push(request.postDataJSON() as Record<string, unknown>);
    });
    let loads = 0;
    page.on('domcontentloaded', () => void loads++);
    await put(page, fault);
    const from = Date.now();
    await toHome(page);
    await home(page);
    console.log(`${name}, ${fault}: Home after ${Date.now() - from} ms, ${loads} page loads, told ${JSON.stringify(told)}`);
    expect(loads).toBeLessThanOrEqual(1);
    if (fault === 'its requests fail') expect(told).toMatchObject([{ status: 0, worker: true, around: 'helped' }]);
    expect(await page.evaluate(async () => [localStorage.getItem('test-1747'), Boolean(await navigator.serviceWorker.getRegistration())])).toEqual(['kept', true]);
    await context.close();
    await shop.stop();
  });

  // Chromium holds the new one back for as long as the dead one is in charge; the last test says what that means there.
  it.runIf(name === 'WebKit')('it answers nothing at all: a new one comes in two open tabs at once, a send on its way arrives once, and what is saved stays', async () => {
    const shop = await openShop();
    shop.nextWorker = FAULTS;
    const { context, page } = await newPhone(browser);
    await firstOnlineVisit(page, shop);
    const other = await context.newPage();
    await other.goto(`${shop.origin}/staff/more`);
    await other.getByTestId('offline-ready').waitFor();
    await loseHome(page);
    await page.evaluate(() => localStorage.setItem('test-1747', 'kept'));
    const loads = [0, 0];
    [page, other].forEach((tab, i) => tab.on('domcontentloaded', () => void loads[i]!++));
    // One send is with the server, which takes its time; the other begins when the worker is dead already.
    shop.slow = (path) => (path === '/api/v1/test-send-1' ? 8_000 : 0);
    const before = shop.served.length;
    const send = sends(page);
    await send(1);
    await page.waitForTimeout(500);
    await put(page, 'it answers nothing');
    await page.waitForTimeout(500);
    await send(2);
    const from = Date.now();
    await Promise.all([page, other].map(async (tab) => {
      await toHome(tab);
      await home(tab);
    }));
    const took = Date.now() - from;
    await page.waitForTimeout(10_000);
    const served = shop.served.slice(before);
    const sent = [1, 2].map((n) => served.filter((path) => path === `/api/v1/test-send-${n}`).length);
    const said = await page.evaluate(() => [1, 2].map((n) => localStorage.getItem(`test-send-${n}`)));
    console.log(`${name}, dead: Home in both tabs after ${took} ms, page loads ${loads.join(' and ')}, sends that arrived ${sent.join(' and ')}, said ${said.join(' and ')}, sw.js asked for ${served.filter((path) => path === '/sw.js').length} times`);
    for (const count of loads) expect(count).toBeLessThanOrEqual(1);
    expect(sent[0]).toBe(1);
    expect(sent[1]).toBeLessThanOrEqual(1);
    expect(await page.evaluate(async () => [localStorage.getItem('test-1747'), (await navigator.serviceWorker.getRegistrations()).length])).toEqual(['kept', 1]);
    await context.close();
    await shop.stop();
  });

  it.runIf(name === 'WebKit').each([
    // The browser asks for it only after the app's own checks for a new version, each as slow.
    ['its script takes 11 seconds, so it takes over long after it was asked for', 11_000, 0],
    ['another tab asked for it, so it takes over 2 seconds after the tap here', 0, 7_000],
  ])('it answers nothing, and the new one comes at another moment: %s. Home opens all the same', async (_when, scriptTakes, first) => {
    const shop = await openShop();
    shop.nextWorker = FAULTS;
    const { context, page } = await newPhone(browser);
    await firstOnlineVisit(page, shop);
    const other = await context.newPage();
    await other.goto(`${shop.origin}/staff/more`);
    await other.getByTestId('offline-ready').waitFor();
    await loseHome(page);
    shop.slow = (path) => (path === '/sw.js' ? scriptTakes : 0);
    let loads = 0;
    page.on('domcontentloaded', () => void loads++);
    await put(page, 'it answers nothing');
    await page.waitForTimeout(500);
    if (first) {
      await toHome(other);
      await page.waitForTimeout(first);
    }
    const from = Date.now();
    await toHome(page);
    await home(page, 120_000);
    console.log(`${name}, dead, script ${scriptTakes} ms, other tab ${first} ms before: Home after ${Date.now() - from} ms, ${loads} page loads`);
    expect(loads).toBeLessThanOrEqual(1);
    await context.close();
    await shop.stop();
  });

  it('a slow line, a worker busy for three seconds and a page busy for six: no new worker, and no page load', async () => {
    const shop = await openShop();
    shop.nextWorker = FAULTS;
    const { context, page } = await newPhone(browser);
    await firstOnlineVisit(page, shop);
    await loseHome(page);
    let loads = 0;
    page.on('domcontentloaded', () => void loads++);
    shop.slow = (path) => (path.startsWith('/assets/home-') ? 16_000 : 0);
    await toHome(page);
    await page.waitForTimeout(4_500);
    await put(page, 'it is busy for 3 seconds');
    // The page is busy too, as the worker is being asked.
    await page.evaluate(() => void setTimeout(() => { for (const from = Date.now(); Date.now() - from < 6_000; ) { /* busy */ } }, 1_000));
    await home(page);
    expect(await script(page)).toBe('/sw.js');
    expect(loads).toBe(0);
    await context.close();
    await shop.stop();
  });
});

// The same test passes without a new worker, with the same times: Home about 48 seconds after the tap and one page load.
it('Chromium keeps a worker that answers nothing, so nothing changes there: each send arrives once, and once it answers again Home opens and push notices arrive', async () => {
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP *.localhost 127.0.0.1'] });
  const shop = await openShop();
  shop.nextWorker = FAULTS;
  const { context, page } = await newPhone(browser);
  // Only Chromium's own tools can send a push notice to a page of a test.
  const tools = await context.newCDPSession(page);
  const ids = new Set<string>();
  tools.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => registrations.forEach(({ registrationId, isDeleted }) => (isDeleted ? ids.delete(registrationId) : ids.add(registrationId))));
  await tools.send('ServiceWorker.enable');
  await firstOnlineVisit(page, shop);
  const own = [...ids];
  await loseHome(page);
  let loads = 0;
  page.on('domcontentloaded', () => void loads++);
  shop.slow = (path) => (path === '/api/v1/test-send-1' ? 8_000 : 0);
  const before = shop.served.length;
  const send = sends(page);
  await send(1);
  await page.waitForTimeout(500);
  await put(page, 'it answers nothing for 25 seconds');
  await page.waitForTimeout(500);
  await send(2);
  const from = Date.now();
  await toHome(page);
  await home(page);
  const took = Date.now() - from;
  await page.waitForTimeout(12_000);
  const served = shop.served.slice(before);
  console.log(`Chromium, nothing for 25 seconds: Home after ${took} ms, ${loads} page loads, ${await script(page)} in charge, sw.js asked for ${served.filter((path) => path === '/sw.js').length} times`);
  expect(loads).toBeLessThanOrEqual(1);
  expect([1, 2].map((n) => served.filter((path) => path === `/api/v1/test-send-${n}`).length)).toEqual([1, 1]);
  expect(await page.evaluate(() => [1, 2].map((n) => localStorage.getItem(`test-send-${n}`)))).toEqual(['answered', 'answered']);
  expect([...ids]).toEqual(own);
  await tools.send('ServiceWorker.deliverPushMessage', { origin: shop.origin, registrationId: own[0]!, data: JSON.stringify({ title: 'Test-1747', body: 'Still here' }) });
  await expect.poll(() => page.evaluate(async () => Boolean(await (await caches.open('test-notices')).match('/Test-1747'))), { timeout: 15_000 }).toBe(true);
  await browser.close();
  await shop.stop();
});
