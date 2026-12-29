import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit, type Browser, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIST_NEXT, firstOnlineVisit, newPhone, openShop, SAVED_SALES } from './sw-shop';

// A screen's own file that does not arrive (issue #1670, ADR-088 decision 11), in Chromium and in WebKit, the browser of every iPhone, on the
// real build. One such file of the newest build used to leave the app on "A new version of the app is ready" for ever.

const HOME = /\/assets\/home-[\w-]+\.js$/;
const NOT_LOADED = 'This page did not load. Check your internet, then try again.';
const NOT_SAVED = 'No internet, and this screen is not saved on this phone yet. It opens when the internet is back.';
const LIED = 'test-1670-lied';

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
    let asked = 0;
    await context.route(HOME, (route) => (++asked <= times ? route.abort() : route.continue()));
    await page.goto(`${shop.origin}/staff`);
    await home(page);
    console.log(`${name}, lost ${times} times: asked ${asked} times, ${loads()} page loads`);
    expect(asked).toBeGreaterThan(times);
    // One page load at most, where the browser remembers for as long as the page lives that the file failed.
    expect(loads()).toBeLessThanOrEqual(2);
    expect(await lied()).toBe(false);
    await end();
  });

  it('lost once while the line about what is new never comes: Home opens without it', async () => {
    const { shop, context, page, loads, lied, end } = await phone();
    let asked = 0;
    let line = 0;
    await context.route(HOME, (route) => (++asked <= 1 ? route.abort() : route.continue()));
    await context.route(/\/assets\/WhatsNewLine-[\w-]+\.js$/, (route) => {
      line++;
      return route.abort();
    });
    await page.goto(`${shop.origin}/staff`);
    await home(page);
    console.log(`${name}, the line lost for good: Home asked ${asked} times, the line ${line} times, ${loads()} page loads`);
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
    const told: unknown[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/api/v1/app/lost-file')) told.push(request.postDataJSON());
    });
    await page.goto(`${shop.origin}/staff`);
    const words = page.getByText(NOT_LOADED);
    await words.waitFor({ timeout: 30_000 });
    // Its own name was known: it was asked for by itself, and not only imported.
    expect(kinds).toContain('fetch');
    const before = kinds.length;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => kinds.length, { timeout: 20_000 }).toBeGreaterThan(before + 1);
    await page.waitForTimeout(3_000);
    expect(await words.isVisible()).toBe(true);
    // The server is told once, with the file and the two builds (#1672).
    const build = expect.stringMatching(/^[0-9a-f]{16}$/) as string;
    expect(told).toEqual([{ file: expect.stringMatching(HOME) as string, status: 0, page: build, server: build, worker: false }]);
    expect(loads()).toBe(1);
    expect(await lied()).toBe(false);
    await context.unroute(HOME);
    await page.getByRole('button', { name: 'Try again' }).click();
    await home(page);
    console.log(`${name}, back after always lost: ${loads()} page loads`);
    expect(loads()).toBeLessThanOrEqual(2);
    expect(await lied()).toBe(false);
    await end();
  });

  it("a spoilt copy that the browser keeps for a year is replaced: the screen opens, now and at the next visit", async () => {
    const { shop, page, loads, lied, end } = await phone();
    let spoilt = 0;
    shop.trouble = (path) => (HOME.test(path) && ++spoilt === 1 ? 'spoilt' : null);
    await page.goto(`${shop.origin}/staff`);
    await home(page);
    console.log(`${name}, spoilt copy: ${loads()} page loads, served ${spoilt} times`);
    // Once spoilt, once anew; from then on the browser's own cache has the good one.
    expect(spoilt).toBe(2);
    expect(loads()).toBeLessThanOrEqual(2);
    const before = loads();
    await page.goto(`${shop.origin}/staff`);
    await home(page);
    expect(loads()).toBe(before + 1);
    console.log(`${name}, spoilt copy, second visit: served ${spoilt} times in all`);
    expect(spoilt).toBe(2);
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
    const lost = new Map<string, number>();
    shop.trouble = (path) => {
      if (!HOME.test(path)) return null;
      lost.set(path, (lost.get(path) ?? 0) + 1);
      return lost.get(path)! <= 2 ? 'lost' : null;
    };
    const before = loads();
    await page.goto(`${shop.origin}/staff`);
    await home(page);
    console.log(`${name}, worker without the file: asked ${[...lost.values()].join(', ')} times`);
    expect(lost.size).toBeGreaterThan(0);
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
    await page.getByRole('link', { name: 'Home' }).first().click();
    const { build } = JSON.parse(readFileSync(join(DIST_NEXT, 'app-build.json'), 'utf8')) as { build: string };
    await page.waitForFunction((b) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === b, build, { timeout: 60_000 });
    await home(page);
    await end();
  });

  it('no internet: the offline words, and the screen opens by itself when it is back', async () => {
    const { shop, context, page, loads, lied, end } = await phone();
    await page.goto(`${shop.origin}/staff/retail/sales`);
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: 30_000 });
    await context.setOffline(true);
    await page.getByRole('link', { name: 'Home' }).first().click();
    await page.getByText(NOT_SAVED).waitFor({ timeout: 30_000 });
    expect(loads()).toBe(1);
    await context.setOffline(false);
    await home(page);
    console.log(`${name}, back online: ${loads()} page loads`);
    expect(loads()).toBeLessThanOrEqual(2);
    expect(await lied()).toBe(false);
    await end();
  });
});
