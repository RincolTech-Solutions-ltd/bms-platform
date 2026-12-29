import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit, type Browser, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIST_NEXT, firstOnlineVisit, newPhone, openShop, SAVED_SALES } from './sw-shop';

// The update screen and the cover of the page that loads next show the business's own icon from the first moment to the last, light and dark, and
// with no internet too (issue #1672, ADR-088 decision 13), in Chromium and in WebKit, the browser of every iPhone. Two real builds: dist
// runs, dist-next is what the server serves.

const SEEN = 'test-1672-seen';
interface Look { where: 'screen' | 'cover'; own: boolean; theme: string | null }

describe.each([
  ['Chromium', chromium, ['--host-resolver-rules=MAP *.localhost 127.0.0.1']],
  ['WebKit', webkit, []],
] as [string, BrowserType, string[]][])("the business's own icon while the app updates, in %s", (name, engine, args) => {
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

  const looks = async (page: Page) => JSON.parse((await page.evaluate((key) => sessionStorage.getItem(key), SEEN)) ?? '[]') as Look[];
  const figures = (page: Page) => page.getByText(SAVED_SALES).first().waitFor({ timeout: 45_000 });

  it.each(['light', 'dark'])('%s: on the update screen, on the cover after it, and with no internet', async (theme) => {
    const shop = await openShop();
    shop.logo = true;
    const { context, page: first } = await newPhone(browser);
    await context.addInitScript((choice) => localStorage.setItem('bms.theme', choice), theme);
    await firstOnlineVisit(first, shop);
    expect(await first.evaluate(() => localStorage.getItem('bms.businessIcon') !== null), 'the icon is kept').toBe(true);
    await first.close();
    // Every picture that any update screen shows, before each frame, kept over the reload.
    await context.addInitScript((key) => {
      let last = '';
      const look = () => {
        const cover = [...document.querySelectorAll<HTMLElement>('.update-cover')].find((el) => el.offsetWidth > 0);
        const icon = cover?.querySelector('img');
        if (cover && icon) {
          const now = JSON.stringify({ where: cover.id === 'update-cover' ? 'cover' : 'screen', own: icon.src.startsWith('data:image/png;base64,'), theme: document.documentElement.getAttribute('data-theme') });
          if (now !== last) sessionStorage.setItem(key, JSON.stringify([...(JSON.parse(sessionStorage.getItem(key) ?? '[]') as unknown[]), JSON.parse(now)]));
          last = now;
        }
        requestAnimationFrame(look);
      };
      look();
    }, SEEN);

    shop.root = DIST_NEXT;
    shop.tooOld = 1;
    shop.slow = (path) => (path === '/index.html' ? 1_500 : 0);
    const page = await context.newPage();
    await page.goto(`${shop.origin}/staff/retail/sales`, { waitUntil: 'commit' });
    await page.waitForFunction((b) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === b, next, { timeout: 90_000 });
    await figures(page);
    const during = await looks(page);
    console.log(`${name}, ${theme}: ${JSON.stringify(during)}`);
    expect(new Set(during.map(({ where }) => where))).toEqual(new Set(['screen', 'cover']));
    for (const look of during) expect(look).toMatchObject({ own: true, theme });

    // The page loads under the cover with nothing but the phone to read from.
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-updating'), undefined, { timeout: 15_000 });
    // The server is gone. Chromium is told so as well; this WebKit, once told, ends every page load with an error of its own and never asks the worker.
    await shop.stop();
    if (name !== 'WebKit') await context.setOffline(true);
    await page.evaluate((key) => {
      sessionStorage.removeItem(key);
      sessionStorage.setItem('bms.updateCover', JSON.stringify({ at: Date.now(), from: 'another' }));
    }, SEEN);
    await page.reload({ waitUntil: 'commit' });
    await figures(page);
    expect(await looks(page)).toEqual([{ where: 'cover', own: true, theme }]);
    await context.close();
  });
});
