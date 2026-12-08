import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// All sales as a bare AppSheet list (issue #1060) in a real browser, on a small phone 360 wide and 640 high: the list is
// the first thing on the screen, so its first row (All) and the first shop are visible without scrolling, the filters
// stay behind the closed Filters button, and each row is the name on the left, the count in small grey text under it and
// ONE amount on the right, a 48px target, the page never scrolling sideways. The page is layout/sales-bare-list.html.

let browser: Browser;

/** The staff top bar and the bottom tab bar of a real phone, together, which the fixture does not draw. */
const CHROME = 120;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(width: number, height: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await openLayout(page, 'layout/sales-bare-list.html', page.locator('.rt-drill-list .rt-group-head').first());
  await settle(page.locator('.rt-drill-list'));
  return page;
}

describe.each([[360, 640], [412, 732]])('All sales on a phone %ipx wide and %ipx high (#1060)', (width, height) => {
  it('shows the first row without scrolling, with the filters closed', async () => {
    const page = await open(width, height);
    expect(await page.evaluate(() => window.scrollY), 'nothing scrolled').toBe(0);
    expect(await page.locator('details.rt-filters').evaluate((d) => (d as HTMLDetailsElement).open), 'the Filters are closed').toBe(false);
    expect(await page.locator('#sales-buyer').isVisible(), 'the buyer search waits behind Filters').toBe(false);
    const rows = page.locator('.rt-drill-list .rt-group-head');
    const first = await rows.first().boundingBox();
    const second = await rows.nth(1).boundingBox();
    expect(await rows.first().innerText()).toMatch(/^All/);
    expect(first, 'the All row is drawn').not.toBeNull();
    // The fixture draws the page without the staff top bar and the bottom tab bar, which take about 120px of a real
    // phone between them (review of #1060): the rows must fit in what is left.
    const room = height - CHROME;
    expect((first?.y ?? height) + (first?.height ?? 0), 'the All row is inside the screen, under the bars').toBeLessThanOrEqual(room);
    expect((second?.y ?? height) + (second?.height ?? 0), 'the first shop is inside the screen, under the bars').toBeLessThanOrEqual(room);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the page never scrolls sideways').toBeLessThanOrEqual(width);
    await page.close();
  });

  it('draws each row as the name, the count in small grey text under it and one amount on the right, 48px high', async () => {
    const page = await open(width, height);
    const rows = await page.locator('.rt-drill-list .rt-group-head').evaluateAll((els) =>
      els.map((el) => {
        const box = el.getBoundingClientRect();
        const title = el.querySelector('.rt-group-title')?.getBoundingClientRect();
        const meta = el.querySelector<HTMLElement>('.rt-group-meta');
        const totals = el.querySelectorAll<HTMLElement>('.rt-group-total');
        const total = totals[0]?.getBoundingClientRect();
        return {
          height: box.height, right: box.right, amounts: totals.length, text: el.textContent ?? '',
          metaBelowTitle: meta && title ? meta.getBoundingClientRect().top >= title.bottom - 1 : false,
          metaSmall: meta ? parseFloat(getComputedStyle(meta).fontSize) < parseFloat(getComputedStyle(el).fontSize) : false,
          totalRight: total && title ? total.left >= title.left : false,
          totalInside: total ? total.right <= box.right + 0.5 : false,
        };
      }),
    );
    expect(rows.length, 'All and the three shops').toBe(4);
    for (const r of rows) {
      expect(r.height, '48px target').toBeGreaterThanOrEqual(48);
      expect(r.right, 'inside the phone').toBeLessThanOrEqual(width);
      expect(r.amounts, 'one amount per row').toBe(1);
      expect(r.metaBelowTitle, 'the count sits under the name').toBe(true);
      expect(r.metaSmall, 'the count is in small text').toBe(true);
      expect(r.totalRight, 'the amount is on the right').toBe(true);
      expect(r.totalInside, 'the amount stays inside the row').toBe(true);
      expect(r.text, 'no sentence of figures').not.toContain('profit');
    }
    await page.close();
  });
});
