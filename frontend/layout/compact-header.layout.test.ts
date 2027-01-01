import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkEnds } from './amount-checks';
import { onDay, openLayout, settle } from './open';

// Issue #1159 (ADR-169 decision 6, docs/ui-rules.md rule 50) on the owner's phone, 412 by 900: on every drill-down list the
// figures come first. The compact header (the period on one row, the back arrow and breadcrumb on one line, Totals and Group by
// as small icons) leaves room for the rows, so at every level, from the top down to the records, the first row of figures
// starts within the top 45% of the screen. The fixture draws the page without the staff top bar, so its height is added.
// The page is layout/compact-header.html. With SHOTS=<folder> each level of each page is saved there.

let browser: Browser;

const WIDTH = 412;
const HEIGHT = 900;
/** The staff top bar on a phone (56px and 8px above and under it, navigation.css), which the fixture does not draw. */
const TOP_BAR = 72;
const LIMIT = HEIGHT * 0.45;
const ROWS = 'main .rt-drill-list .list-row, main .rt-card';
/**
 * The cash lists open day by day (issue #1513): their levels are the steps the server adds up (issue #1873, layout/cash-steps-stub.ts),
 * named in the address; they open on the first step.
 */
const AT: Record<string, string> = { expenses: '&by=levels', savings: '&by=levels', banking: '&by=levels', withdrawals: '&by=levels', advances: '&tab=all&by=levels' };

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

/** The top of the first row of figures on screen, or null when the level has none. */
async function firstRowTop(page: Page, rows: string): Promise<number | null> {
  return page.evaluate((sel) => {
    const rows = [...document.querySelectorAll<HTMLElement>(sel)].filter((e) => e.getBoundingClientRect().height > 0);
    return rows.length > 0 ? Math.min(...rows.map((e) => e.getBoundingClientRect().top + window.scrollY)) : null;
  }, rows);
}

const PAGES = ['report', 'expenses', 'savings', 'banking', 'withdrawals', 'advances', 'sales', 'purchases'];

describe.each(PAGES)('the %s list at 412 by 900 (#1159)', (name) => {
  it('starts the first row of figures within the top 45% of the screen at every level', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/compact-header.html?page=${name}${AT[name] ?? ''}`, page.locator(ROWS));
    await settle(page.locator('main'));
    // Up to the top first: the cash book lists open on their newest month.
    const root = page.locator('main .rt-group-trail li:first-child button');
    if (await root.count()) {
      await root.click();
      await page.locator('main .rt-drill-list').first().waitFor();
      await settle(page.locator('main'));
    }
    const shots = process.env.SHOTS;
    const tops: string[] = [];
    for (let level = 0; level < 10; level++) {
      const top = await firstRowTop(page, AT[name] ? `${ROWS}, main .row-list .list-row` : ROWS);
      if (top === null) break;
      tops.push(`level ${level}: ${Math.round(top + TOP_BAR)}px`);
      if (shots) await page.screenshot({ path: `${shots}/${name}-${level}.png` });
      expect(top + TOP_BAR, `the first row at level ${level} (${tops.join(', ')})`).toBeLessThanOrEqual(LIMIT);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `no sideways scroll at level ${level}`).toBeLessThanOrEqual(WIDTH);
      expect(await page.evaluate(checkEnds), `amounts that do not end on one line at level ${level}`).toEqual([]);
      // One level down: the first group after All, or the end when this level is the records.
      const groups = page.locator('main .rt-drill-list .list-row').filter({ hasNotText: /^All/ });
      const count = await groups.count();
      if (count < 1) break;
      const before = await page.evaluate(() => window.location.href);
      await groups.first().click();
      await page.waitForFunction((was) => window.location.href !== was, before);
      await page.waitForTimeout(150);
      await settle(page.locator('main'));
    }
    expect(tops.length, 'at least the top and one level under it').toBeGreaterThanOrEqual(2);
    await page.close();
  });
});

// Issue #1837: on the 1st the newest month has one day, and the last 30 days are of other months, and of another year on 1 January. They are
// all on the screen at once, one line each. Issue #1873: By day is the view that lists the days; the steps open on the shops.
describe.each([['2026-12-01', 'Yesterday, 30 Nov'], ['2027-01-01', 'Yesterday, 31 Dec']] as const)('the first day of a month, %s', (day, before) => {
  it.each([412, 360])('lists the days of every month in the chosen days, each name on one line, at %i wide', async (width) => {
    const page = await browser.newPage({ viewport: { width, height: HEIGHT }, hasTouch: true, isMobile: true });
    await onDay(page, day);
    await openLayout(page, 'layout/compact-header.html?page=banking&by=days', page.locator('main .list-row'));
    await settle(page.locator('main'));
    expect(await page.locator('main .rt-group-trail').count(), 'nothing opened').toBe(0);
    const names = page.locator('main .list-row .list-row-title');
    expect((await names.allInnerTexts()).slice(0, 2)).toEqual([expect.stringMatching(/^Today, 1 (Dec|Jan)$/), before]);
    expect(await names.evaluateAll((all) => all.filter((t) => t.getBoundingClientRect().height > parseFloat(getComputedStyle(t).lineHeight) * 1.5).map((t) => t.textContent)), 'names over two lines').toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/first-of-${day}-${width}.png` });
    await page.locator('main .list-row').filter({ hasText: before }).click();
    // The one record of that day opens, under the way back to the list, with its date in full.
    expect(await page.locator('main .rt-group-trail').innerText()).toContain('Cash banked');
    expect(await page.locator('main').innerText()).toContain(`${before.replace('Yesterday, ', '')} ${Number(day.slice(0, 4)) - (day.endsWith('01-01') ? 1 : 0)}`);
    await page.close();
  });
});
