import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit, type Browser, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIST_NEXT, newPhone, OPEN_MS, openShop, SAVED_SALES } from './sw-shop';

// A tab left open overnight in a browser with no service worker (issue #1425, ADR-088 decision 5, FR-RET-103), in real browsers with two
// builds: dist is open, then dist-next is what the server serves. Coming back to the tab opens the new build, once, on the same screen.

const LINK = '/staff/retail/sales?from=link';

describe.each([
  ['Chromium', chromium, ['--host-resolver-rules=MAP *.localhost 127.0.0.1']],
  ['WebKit', webkit, []],
] as [string, BrowserType, string[]][])('a tab from before the release, with no service worker, in %s', (name, engine, args) => {
  let browser: Browser;
  let build = '';
  beforeAll(async () => {
    if (!existsSync(join(DIST_NEXT, 'app-build.json'))) throw new Error('dist-next is missing: run BMS_BUILD_SALT=next npx vite build --outDir dist-next');
    build = (JSON.parse(readFileSync(join(DIST_NEXT, 'app-build.json'), 'utf8')) as { build: string }).build;
    browser = await engine.launch({ args });
  });
  afterAll(async () => {
    await browser?.close();
  });

  const see = (page: Page, state: 'hidden' | 'visible', hours: number) =>
    page.evaluate(([v, h]) => {
      const now = Date.now.bind(Date);
      Date.now = () => now() + h * 3_600_000;
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
      document.dispatchEvent(new Event('visibilitychange'));
    }, [state, hours] as [string, number]);

  it.each(['none', 'never registers'])('service worker: %s', async (kind) => {
    const shop = await openShop();
    // Playwright's block leaves navigator.serviceWorker there and never registers one; Chrome on an iPhone has none at all.
    const { context, page } = await newPhone(browser, 'block');
    if (kind === 'none') await context.addInitScript(() => void Reflect.deleteProperty(Navigator.prototype, 'serviceWorker'));
    let opened = 0;
    page.on('domcontentloaded', () => void opened++);
    await page.goto(`${shop.origin}${LINK}`);
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: 30_000 });
    expect(await page.evaluate(() => 'serviceWorker' in navigator)).toBe(kind !== 'none');
    shop.root = DIST_NEXT;
    await see(page, 'hidden', 0);
    const back = Date.now();
    await see(page, 'visible', 9);
    await page.waitForFunction((b) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === b, build, { timeout: OPEN_MS });
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: OPEN_MS });
    console.log(`${name}, service worker ${kind}: back after a night, the new build's screen in ${Date.now() - back}ms`);
    await page.waitForTimeout(3_000);
    expect(opened).toBe(2);
    expect(page.url()).toBe(`${shop.origin}${LINK}`);
    await context.close();
    await shop.stop();
  });

  it("the small file of the line about what is new does not come: Home stands, and nothing loads again (review of #1632)", async () => {
    const shop = await openShop();
    const { context, page } = await newPhone(browser, 'block');
    let opened = 0;
    let missed = 0;
    page.on('domcontentloaded', () => void opened++);
    await context.route(/\/assets\/WhatsNewLine-/, (route) => {
      missed += 1;
      return route.abort();
    });
    await page.goto(`${shop.origin}/staff`);
    await page.getByRole('heading', { name: 'Home', level: 1 }).waitFor({ timeout: OPEN_MS });
    await page.waitForTimeout(3_000);
    expect(missed).toBeGreaterThan(0);
    expect(opened).toBe(1);
    expect(await page.getByRole('heading', { name: 'Home', level: 1 }).isVisible()).toBe(true);
    expect(await page.locator('.update-cover-on').count()).toBe(0);
    await context.close();
    await shop.stop();
  });
});
