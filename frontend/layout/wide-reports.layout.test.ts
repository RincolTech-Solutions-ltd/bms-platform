import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { largeTextOffenders, offenders } from './amount-checks';
import { openLayout, settle } from './open';

// The reports that are a wide table on a computer (issue #1810, docs/ui-rules.md rule 53), on a phone: nothing in them scrolls sideways,
// opened or closed, every amount of nine digits is whole, and what a finger taps has 48px. That nothing of a table is lost in its rows
// is src/areas/staff/wide-reports.dom.test.tsx.

const REPORTS = ['worth', 'evaluation', 'profit', 'received', 'statement', 'credit', 'ageing', 'reconciliation', 'old-loan', 'analysis', 'analysis-cash', 'health', 'orders', 'count', 'count-waiting', 'dashboard', 'arrears', 'revenue', 'members', 'rows-behind', 'chart-table'];
// Records whose figures were one sentence: a line table, and rows with a line for each figure.
const RECORDS = ['quotation', 'order', 'income'];
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(width: number, height: number, report: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: width < 720 });
  await openLayout(page, `layout/wide-reports.html?report=${report}`, page.locator('main > *').first());
  const category = page.getByRole('button', { name: /expected profit/ });
  if (await category.count()) await category.click();
  await page.locator('main :is(table, .list-row)').first().waitFor({ state: 'attached' });
  await settle(page.locator('main'));
  return page;
}

/** In the page: the boxes on screen that hold more than they show from side to side, but for the chips over a list, a strip by design. It stands alone. */
const sideways = () =>
  [...document.querySelectorAll<HTMLElement>('main, main *')]
    .filter((e) => !e.matches('.count-chips') && e.checkVisibility() && /auto|scroll/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1)
    .map((e) => `${e.className}: ${e.scrollWidth} in ${e.clientWidth}, ${e.textContent?.slice(0, 60)}`);

/** In the page: what a finger taps in the rows and is under 48px high. A link inside a sentence keeps the height of its text (rule 12). */
const small = () =>
  [...document.querySelectorAll<HTMLElement>('.phone-rows summary, .phone-row-title > .figure-link, .phone-row-parts dd > .figure-link, .phone-rows details > .btn')]
    .filter((e) => e.checkVisibility() && e.getBoundingClientRect().height < 47.5)
    .map((e) => `${e.getBoundingClientRect().height}px: ${e.textContent}`);

/** In the page: two things a finger taps in the rows that stand over each other. */
const met = () => {
  const taps = [...document.querySelectorAll<HTMLElement>('.phone-rows-box :is(a, button, summary)')].filter((e) => e.checkVisibility()).map((e) => ({ words: e.textContent?.slice(0, 40), box: e.getBoundingClientRect() }));
  return taps.flatMap((p, i) => taps.slice(i + 1)
    .filter((q) => p.box.left < q.box.right - 0.5 && q.box.left < p.box.right - 0.5 && p.box.top < q.box.bottom - 0.5 && q.box.top < p.box.bottom - 0.5)
    .map((q) => `${p.words} and ${q.words}`));
};

describe.each([[412, 915], [360, 760]])('a wide report at %i by %i', (width, height) => {
  it.each([...REPORTS, ...RECORDS])('%s has nothing to push sideways', async (report) => {
    const page = await open(width, height, report);
    if (!RECORDS.includes(report)) expect(await page.locator('main .phone-rows').count(), 'its rows').toBeGreaterThan(0);
    for (const opened of [false, true]) {
      await page.evaluate((o) => document.querySelectorAll('main details').forEach((d) => { (d as HTMLDetailsElement).open = o; }), opened);
      expect(await page.evaluate(sideways), opened ? 'opened' : 'closed').toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
      expect(await page.evaluate(small), 'targets under 48px').toEqual([]);
      expect(await page.evaluate(met), 'targets over each other').toEqual([]);
    }
    expect([...(await offenders(page)).bad, ...(width === 360 ? await largeTextOffenders(page) : [])]).toEqual([]);
    await page.close();
  });
});

it('is the full table on a computer, and on paper printed from a phone', async () => {
  const wide = await open(1280, 800, 'credit');
  expect(await wide.locator('main table').first().isVisible()).toBe(true);
  expect(await wide.locator('.phone-rows').count()).toBe(0);
  await wide.close();
  const phone = await open(360, 760, 'credit');
  expect(await phone.locator('main table').first().isVisible()).toBe(false);
  await phone.emulateMedia({ media: 'print' });
  expect(await phone.locator('main table').first().isVisible()).toBe(true);
  expect(await phone.locator('.phone-rows').first().isVisible()).toBe(false);
  await phone.close();
});
