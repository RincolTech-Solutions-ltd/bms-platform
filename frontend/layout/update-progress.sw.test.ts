import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit, type Browser, type BrowserContext, type BrowserType } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIST_NEXT, firstOnlineVisit, newPhone, openShop, SAVED_SALES } from './sw-shop';

// The update screen over a real update (issue #1594, ADR-088 decision 9): dist is on the phone, the server refuses it as too old and serves
// dist-next, whose real service worker saves its files over a slow link. What the screen says is compared with what the phone's caches
// hold at that very moment. In Chromium and in WebKit, the browser of every iPhone.

const DIARY = 'test-1594-diary';
interface Line { said: string; share: string | null; saved: number; needed: number; page: boolean }

/** Notes each thing the update screen says, with what is saved of the new build just after, and keeps it over the reload. */
const keepDiary = (context: BrowserContext, build: string) =>
  context.addInitScript(({ key, next }) => {
    let last = '';
    const read = async () => {
      if (!(await caches.has(`bms-assets-${next}`))) return { saved: 0, needed: 0, page: false };
      const own = await caches.open(`bms-assets-${next}`);
      const list = (await (await own.match('/offline-files.json'))?.json()) as { shell: string[]; required: string[] } | undefined;
      const held = new Set((await own.keys()).map((r) => new URL(r.url).pathname));
      const needed = [...(list?.shell ?? []), ...(list?.required ?? [])];
      return { saved: needed.filter((name) => held.has(`/${name}`)).length, needed: needed.length, page: held.has('/index.html') };
    };
    const look = async () => {
      const bar = document.querySelector('.update-cover-on .update-bar');
      const said = bar ? (document.querySelector('.update-cover-on .update-share')?.textContent ?? 'no share') : '';
      if (said && said !== last) {
        last = said;
        const share = bar!.getAttribute('aria-valuenow');
        const line = { said, share, ...(await read()) };
        sessionStorage.setItem(key, JSON.stringify([...(JSON.parse(sessionStorage.getItem(key) ?? '[]') as unknown[]), line]));
      }
      setTimeout(() => void look(), 50);
    };
    void look();
  }, { key: DIARY, next: build });

describe.each([
  ['Chromium', chromium, ['--host-resolver-rules=MAP *.localhost 127.0.0.1']],
  ['WebKit', webkit, []],
] as [string, BrowserType, string[]][])('the update screen during a real update, in %s', (name, engine, args) => {
  let browser: Browser;
  beforeAll(async () => {
    if (!existsSync(join(DIST_NEXT, 'app-build.json'))) throw new Error('dist-next is missing: run BMS_BUILD_SALT=next npx vite build --outDir dist-next');
    browser = await engine.launch({ args });
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('says what is really saved, only ever more, and ends on the new version', async () => {
    const of = (dist: string) => (JSON.parse(readFileSync(join(dist, 'app-build.json'), 'utf8')) as { build: string }).build;
    const shop = await openShop();
    const { context, page: first } = await newPhone(browser);
    await firstOnlineVisit(first, shop);
    await first.close();
    await keepDiary(context, of(DIST_NEXT));

    shop.root = DIST_NEXT;
    shop.tooOld = 1;
    shop.link = { ms: 200, kbps: 800 };
    const page = await context.newPage();
    await page.goto(`${shop.origin}/staff/retail/sales`, { waitUntil: 'commit' });
    await page.getByRole('alertdialog', { name: 'Updating the app' }).waitFor({ timeout: 30_000 });
    await page.waitForFunction((b) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === b, of(DIST_NEXT), { timeout: 90_000 });
    shop.link = null;
    await page.getByText(SAVED_SALES).first().waitFor({ timeout: 30_000 });
    expect(await page.locator('.update-cover-on').count()).toBe(0);

    const diary = JSON.parse((await page.evaluate((key) => sessionStorage.getItem(key), DIARY)) ?? '[]') as Line[];
    const told = diary.map((line) => `${line.said} (${line.saved} of ${line.needed})`).join(', ');
    console.log(`${name}, the update screen said: ${told}`);
    const shares = diary.filter((line) => /^\d+%$/.test(line.said));
    expect(shares.length, told).toBeGreaterThan(1);
    shares.forEach((line, i) => {
      const share = Number.parseInt(line.said, 10);
      expect(line.share).toBe(String(share));
      expect(share, told).toBeLessThan(100);
      // Read a moment later than the screen did, so there may be more by then, never less.
      expect(share, told).toBeLessThanOrEqual(Math.floor((100 * line.saved) / line.needed));
      if (i > 0) expect(share, told).toBeGreaterThan(Number.parseInt(shares[i - 1]!.said, 10));
    });
    for (const line of diary.filter((l) => l.said === 'Opening the new version')) expect(line.saved === line.needed && line.page, told).toBe(true);
    await context.close();
    await shop.stop();
  });
});
