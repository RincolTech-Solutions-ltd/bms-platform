import { chromium, type Browser, type Locator } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// The expense records grouped with a total at every level (issue #816) on a phone 412 wide: shop, year, month, category (#1142) and day
// headers are 48px targets inside the phone, a long category name and a large total wrap instead of widening the page, every
// total is in tabular figures, and a group has one border width all round and no gradient. The page is layout/cash-totals.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 412;

describe('cash book totals at 412px (#816)', () => {
  it('keeps every group header, its total and its words inside the phone', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
    // Its levels are the steps the server adds up (issue #1873; layout/cash-steps-stub.ts stands in for it): they open on the first step,
    // the shops, with nothing opened.
    await openLayout(page, 'layout/cash-totals.html?by=levels', page.locator('.rt-drill-list .list-row', { hasText: 'Test Branch A' }));

    // Issue #1062: every row of a level is the catalogue's ListRow inside the level's own list.
    const readHeads = () => page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.rt-drill-list > li > .list-row')].map((h) => {
        const box = h.getBoundingClientRect();
        const group = getComputedStyle(h);
        return {
          right: box.right, height: box.height,
          over: [...h.querySelectorAll<HTMLElement>('*')].filter((e) => e.getBoundingClientRect().right > box.right + 0.5).map((e) => e.textContent),
          // Issue #1060: a bare row, never a side or top stripe: the row's own edges share one width (the hairline
          // between rows is the list's, no thicker than 1px).
          edges: new Set([group.borderLeftWidth, group.borderRightWidth, group.borderTopWidth, group.borderBottomWidth]).size
            + (parseFloat(getComputedStyle(h.parentElement as HTMLElement).borderTopWidth) > 1 ? 1 : 0),
          gradient: group.backgroundImage !== 'none'
        };
      }),
    );
    const readTotals = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.list-row-amount .num')].map((e) => getComputedStyle(e).fontVariantNumeric));
    let heads: Awaited<ReturnType<typeof readHeads>> = [];
    let totals: string[] = [];
    const visit = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
      const hs = await readHeads();
      for (const h of hs) {
        expect(h.right, 'header inside the phone').toBeLessThanOrEqual(WIDTH);
        expect(h.height, '56px row, as the catalogue (issue #1062)').toBeGreaterThanOrEqual(56);
        expect(h.over, 'nothing past the header').toEqual([]);
        expect(h.edges, 'no side or top stripe').toBe(1);
        expect(h.gradient, 'no gradient').toBe(false);
      }
      heads = heads.concat(hs);
      totals = totals.concat(await readTotals());
    };
    // A handle's own waitForElementState('hidden') throws instead of resolving when the click already removed it by
    // the time this runs (the state update is local and synchronous, no network to await); a fresh locator for the
    // row's own words, waited for detached, succeeds whichever side of that race this lands on (scoped to button,
    // never the bare div the level just chosen draws for itself, which can repeat the very row's own words).
    // Issue #1139: a day's row can repeat its month's own words ("December 2026 ... Spent in 2 expenses"), so a group
    // chosen is known by the breadcrumb naming its title, not by its row's words going (the same wait as the usage walk).
    const open = async (row: Locator) => {
      const title = (await row.locator('.list-row-title').count()) > 0 ? (await row.locator('.list-row-title').textContent())?.trim() : undefined;
      const label = (await row.textContent())?.trim();
      await row.click();
      if (title) await page.getByRole('navigation', { name: 'Where you are' }).getByText(title, { exact: true }).waitFor();
      else if (label) await page.locator('button', { hasText: label }).first().waitFor({ state: 'detached' });
      await page.waitForTimeout(300);
    };

    // The top: both shops, with the voided record left out of the total and counted apart; no breadcrumb, nothing is opened.
    expect(await page.getByRole('navigation', { name: 'Where you are' }).count(), 'nothing opened').toBe(0);
    await visit();
    const shopA = (await page.locator('.rt-drill-list .list-row', { hasText: 'Test Branch A' }).textContent()) ?? '';
    const shopB = (await page.locator('.rt-drill-list .list-row', { hasText: 'Test Branch B' }).textContent()) ?? '';
    expect(shopA, 'the first shop totals what was spent, the voided record left out').toContain('UGX 987,656,321');
    expect(shopB).toContain('UGX 4,000');
    // A step names the shop and its amount, nothing more (issues #1861, #1873): how many there were is on the days and in the records.
    for (const said of [shopA, shopB]) expect(said).not.toContain('expense');

    // Shop A, then its year, month and day, one step a screen (the first real row is the newest), down to the categories of that day,
    // which open onto their records: the large total is on the rows on the way, the long category name on the record's row at the end.
    await open(page.locator('.rt-drill-list .list-row', { hasText: 'Test Branch A' }));
    await visit();
    const long = page.locator('.rt-drill-list .list-row', { hasText: 'Test transport, fuel and delivery costs' });
    for (let step = 0; step < 4 && (await long.count()) === 0; step++) {
      await open(page.locator('.rt-drill-list > li > .list-row').filter({ hasNotText: /^All/ }).first());
      await visit();
    }
    // Issue #1142: expenses have the category in their order; the long name is a row.
    await open(long);
    await visit();
    // Its one day, then the records of that day.
    await open(page.locator('.rt-drill-list > li > .list-row').filter({ hasNotText: /^All/ }).first());
    await visit();
    const record = page.locator('main .list-row', { hasText: 'Test item 01' });
    expect(await record.count(), 'the day\'s record is one row').toBe(1);
    const box = await record.boundingBox();
    expect((box?.x ?? WIDTH) + (box?.width ?? 1), 'the row inside the phone').toBeLessThanOrEqual(WIDTH);

    expect(heads.length).toBeGreaterThanOrEqual(4);
    expect(totals.length).toBeGreaterThanOrEqual(3);
    expect(totals.every((v) => v.includes('tabular-nums'))).toBe(true);
    await page.close();
  });
});
