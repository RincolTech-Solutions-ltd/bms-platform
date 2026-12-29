import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit, type Browser, type BrowserType, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIST_NEXT, firstOnlineVisit, newPhone, openShop, SAVED_SALES } from './sw-shop';

// A screen's own file that does not arrive (issue #1670, ADR-088 decision 11), in Chromium and in WebKit, the browser of every iPhone, on the
// real build. One such file of the newest build used to leave the app on "A new version of the app is ready" for ever.

// Home's own script and home-cards, which Home shares with the frame around every screen: more than one file, so each is counted by itself.
const HOME = /\/assets\/home-[\w-]+\.js$/;
const NOT_LOADED = 'This page did not open, but the internet works. Tap Try again.';
const NOT_SAVED = 'No internet, and this screen is not saved on this phone yet. It opens when the internet is back.';
const LIED = 'test-1670-lied';

/** Counts each file by itself. */
function counting() {
  const times = new Map<string, number>();
  return {
    add: (path: string) => {
      times.set(path, (times.get(path) ?? 0) + 1);
      return times.get(path)!;
    },
    each: () => [...times.values()],
    said: () => [...times].map(([path, n]) => `${path.replace('/assets/', '')} ${n}`).join(', '),
  };
}
const pathOf = (route: Route) => new URL(route.request().url()).pathname;
/** The Retail tab: a phone on All sales has no link to Home, and the file of Retail's own first page is not here yet either. */
const toRetail = (page: Page) => page.getByRole('link', { name: 'Retail', exact: true }).first().click();
const retail = (page: Page) => page.getByRole('heading', { name: 'Retail', level: 1 }).waitFor({ timeout: 45_000 });

const home = (page: Page) => page.getByRole('heading', { name: 'Home', level: 1 }).waitFor({ timeout: 45_000 });

describe.each([
  ['Chromium', chromium, ['--host-resolver-rules=MAP *.localhost 127.0.0.1']],
  ['WebKit', webkit, []],
] as [string, BrowserType, string[]][])('a screen file that does not arrive, in %s', (name, engine, args) => {
  let browser: Browser;
  beforeAll(async () => {
    if (!existsSync(join(DIST_NEXT, 'app-build.json'))) throw new Error('dist-next is missing: run BMS_BUILD_SALT=next npx vite build --outDir dist-next');
    browser = await engine.launch({ args });
  });
  afterAll(async () => {
    await browser?.close();
  });

  /** A phone that notes every word of a new version it is shown, over page loads too, and counts its page loads. */
  const phone = async (serviceWorkers: 'allow' | 'block' = 'block') => {
    const shop = await openShop();
    const { context, page } = await newPhone(browser, serviceWorkers);
    await context.addInitScript((key) => {
      const look = () => {
        const words = document.getElementById('root')?.textContent ?? '';
        if (/new version of the app/i.test(words) || document.querySelector('.update-cover-on') || document.documentElement.hasAttribute('data-updating')) sessionStorage.setItem(key, 'yes');
        setTimeout(look, 25);
      };
      look();
    }, LIED);
    let loads = 0;
    page.on('domcontentloaded', () => void loads++);
    return {
      shop, context, page,
      loads: () => loads,
      lied: () => page.evaluate((key) => sessionStorage.getItem(key) !== null, LIED),
      end: async () => {
        await context.close();
        await shop.stop();
      },
    };
  };

  it.each([1, 4])('lost %i times: the screen opens by itself, and nothing is said', async (times) => {
    const { shop, context, page, loads, lied, end } = await phone();
    const asked = counting();
    await context.route(HOME, (route) => (asked.add(pathOf(route)) <= times ? route.abort() : route.continue()));
    await page.goto(`${shop.origin}/staff`);
    await home(page);
    console.log(`${name}, lost ${times} times: asked for ${asked.said()}, ${loads()} page loads`);
    expect(asked.each().length).toBeGreaterThan(0);
    for (const n of asked.each()) expect(n).toBeGreaterThan(times);
    // One page load at most, where the browser remembers for as long as the page lives that the file failed.
    expect(loads()).toBeLessThanOrEqual(2);
    expect(await lied()).toBe(false);
    await end();
  });

  it('lost once while the line about what is new never comes: Home opens without it', async () => {
    const { shop, context, page, loads, lied, end } = await phone();
    const asked = counting();
    let line = 0;
    await context.route(HOME, (route) => (asked.add(pathOf(route)) <= 1 ? route.abort() : route.continue()));
    await context.route(/\/assets\/WhatsNewLine-[\w-]+\.js$/, (route) => {
      line++;
      return route.abort();
    });
    await page.goto(`${shop.origin}/staff`);
    await home(page);
    console.log(`${name}, the line lost for good: asked for ${asked.said()}, the line ${line} times, ${loads()} page loads`);
    expect(line).toBeGreaterThan(0);
    expect(loads()).toBeLessThanOrEqual(2);
    expect(await lied()).toBe(false);
    await end();
  });

  it('always lost on the newest build: true words, no page load by itself, and Try again opens it once the file comes', async () => {
    const { shop, context, page, loads, lied, end } = await phone();
    const kinds: string[] = [];
    await context.route(HOME, (route) => {
      kinds.push(route.request().resourceType());
      return route.abort();
    });
    const told: { file: string }[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/api/v1/app/lost-file')) told.push(request.postDataJSON() as { file: string });
    });
    await page.goto(`${shop.origin}/staff`);
    const words = page.getByText(NOT_LOADED);
    await words.waitFor({ timeout: 30_000 });
    // Its own name was known: it was asked for by itself, and not only imported.
    expect(kinds).toContain('fetch');
    const before = kinds.length;
    // Free again once its try is over: until then the words stand there too, and what comes back meanwhile opens the screen without a tap.
    const free = page.locator('#root button:not([aria-busy="true"])', { hasText: 'Try again' });
    await free.click();
    await expect.poll(() => kinds.length, { timeout: 20_000 }).toBeGreaterThan(before + 1);
    await free.waitFor({ timeout: 30_000 });
    expect(await words.isVisible()).toBe(true);
    // The server is told once of each file, with the two builds, however often it is asked for (#1672). More than one file of Home is lost here.
    const build = expect.stringMatching(/^[0-9a-f]{16}$/) as string;
    console.log(`${name}, always lost: told of ${told.map(({ file }) => file.replace('/assets/', '')).join(', ')}`);
    expect(told.length).toBeGreaterThan(0);
    expect(new Set(told.map(({ file }) => file)).size).toBe(told.length);
    for (const report of told) expect(report).toEqual({ file: expect.stringMatching(HOME) as string, status: 0, page: build, server: build, worker: false, lost: expect.any(Number) as number, of: expect.any(Number) as number, took: expect.any(Number) as number, said: null, around: 'no' });
    expect(loads()).toBe(1);
    expect(await lied()).toBe(false);
    await context.unroute(HOME);
    await free.click();
    await home(page);
    console.log(`${name}, back after always lost: ${loads()} page loads`);
    expect(loads()).toBeLessThanOrEqual(2);
    expect(await lied()).toBe(false);
    await end();
  });

  it("a spoilt copy that the browser keeps for a year is replaced: the screen opens, now and at the next visit", async () => {
    const { shop, page, loads, lied, end } = await phone();
    const served = counting();
    shop.trouble = (path) => (HOME.test(path) && served.add(path) === 1 ? 'spoilt' : null);
    await page.goto(`${shop.origin}/staff`);
    await home(page);
    console.log(`${name}, spoilt copy: ${loads()} page loads, served ${served.said()}`);
    // Each file once spoilt and once anew. In WebKit once more after the page load: that is what was seen, and why is not known. It may keep nothing
    // that a fetch() brought, or ask again on a reload. From then on both have the good copy.
    const asks = name === 'WebKit' ? 3 : 2;
    expect(served.each().length).toBeGreaterThan(0);
    for (const n of served.each()) expect(n).toBe(asks);
    expect(loads()).toBeLessThanOrEqual(2);
    const before = loads();
    await page.goto(`${shop.origin}/staff`);
    await home(page);
    expect(loads()).toBe(before + 1);
    console.log(`${name}, spoilt copy, second visit: served ${served.said()} in all`);
    for (const n of served.each()) expect(n).toBe(asks);
    expect(await lied()).toBe(false);
    await end();
  });

  it('the worker misses the file and its request is lost twice: the page never notices', async () => {
    const { shop, page, loads, lied, end } = await phone('allow');
    await firstOnlineVisit(page, shop);
    await page.evaluate(async () => {
      for (const cache of await caches.keys()) {
        const own = await caches.open(cache);
        for (const file of await own.keys()) if (/\/assets\/home-/.test(file.url)) await own.delete(file);
      }
    });
    const lost = counting();
    shop.trouble = (path) => (HOME.test(path) && lost.add(path) <= 2 ? 'lost' : null);
    const before = loads();
    await page.goto(`${shop.origin}/staff`);
    await home(page);
    console.log(`${name}, worker without the file: asked for ${lost.said()}`);
    expect(lost.each().length).toBeGreaterThan(0);
    expect(loads()).toBe(before + 1);
    expect(await lied()).toBe(false);
    await end();
  });

  it('gone since a release: the app still updates by itself', async () => {
    const { shop, page, end } = await phone();
    await page.goto(`${shop.origin}/staff/retail/sales`);
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: 30_000 });
    shop.root = DIST_NEXT;
    shop.previousGone = true;
    await toRetail(page);
    const { build } = JSON.parse(readFileSync(join(DIST_NEXT, 'app-build.json'), 'utf8')) as { build: string };
    await page.waitForFunction((b) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === b, build, { timeout: 60_000 });
    await retail(page);
    await end();
  });

  it('no internet: the offline words, and the screen opens by itself when it is back', async () => {
    const { shop, context, page, loads, lied, end } = await phone();
    await page.goto(`${shop.origin}/staff/retail/sales`);
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: 30_000 });
    await context.setOffline(true);
    await toRetail(page);
    await page.getByText(NOT_SAVED).waitFor({ timeout: 30_000 });
    expect(loads()).toBe(1);
    await context.setOffline(false);
    await retail(page);
    console.log(`${name}, back online: ${loads()} page loads`);
    expect(loads()).toBeLessThanOrEqual(2);
    expect(await lied()).toBe(false);
    await end();
  });
});
