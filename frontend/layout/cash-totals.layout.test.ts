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
    // Its levels (Group by, issue #1513) open on the newest month (issues #816, #1139), so the breadcrumb is what draws first, over that
    // month's days.
    await openLayout(page, 'layout/cash-totals.html?by=levels', page.locator('.rt-group-trail').first());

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

    // The newest month opens on arrival (issue #1139's startOpen): its days are the headers to check.
    await visit();

    // Back to the top: both shops, with the voided record left out of the total and counted apart.
    // The breadcrumb's first crumb, All (issue #1159). The top level's own first row reads All too, so open()'s wait for a button
    // with the tapped words to go would never end there; the top is known by the breadcrumb going, as DrillTrail draws none.
    const trail = page.getByRole('navigation', { name: 'Where you are' });
    await trail.getByRole('button', { name: 'All', exact: true }).click();
    await trail.waitFor({ state: 'detached' });
    await page.locator('.rt-drill-list .list-row', { hasText: 'Test Branch A' }).waitFor();
    await visit();
    const shopA = (await page.locator('.rt-drill-list .list-row', { hasText: 'Test Branch A' }).textContent()) ?? '';
    const shopB = (await page.locator('.rt-drill-list .list-row', { hasText: 'Test Branch B' }).textContent()) ?? '';
    expect(shopA, 'the first shop totals what was spent, the voided record left out').toContain('UGX 987,656,321');
    expect(shopA).toContain('Spent in 2 expenses, 1 voided (not counted)');
    expect(shopB).toContain('UGX 4,000');
    expect(shopB).toContain('Spent in 1 expense');

    // Shop A, down through its year and month to its days (issue #1139; the first real row reaches each), then the newest
    // day, which opens straight onto its records: the large total is on the rows on the way, the long category name on the
    // record's row at the end. The first row that is not All, which a single year has none of (issue #1410).
    await open(page.locator('.rt-drill-list .list-row', { hasText: 'Test Branch A' }));
    await visit();
    await open(page.locator('.rt-drill-list > li > .list-row').filter({ hasNotText: /^All/ }).first());
    await visit();
    await open(page.locator('.rt-drill-list > li > .list-row').filter({ hasNotText: /^All/ }).first());
    await visit();
    // Issue #1142: expenses put the category between the month and the day, as the owner's old app did; the long name is a row.
    await open(page.locator('.rt-drill-list .list-row', { hasText: 'Test transport, fuel and delivery costs' }));
    await visit();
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
