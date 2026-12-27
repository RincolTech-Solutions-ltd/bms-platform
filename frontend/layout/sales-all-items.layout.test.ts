import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// All sales, All items (issue #1616) in a real browser on a phone: the big amount and then the item rows, each the name on the left
// with the quantity and the profit in one muted line under it, and one amount on the right in tabular figures. A 60 character name
// gives way and the amount never does; no row is more than 72px high unless its name wraps (rule 68), and the page never scrolls
// sideways. The page is layout/sales-all-items.html.

let browser: Browser;

/** The staff top bar and the bottom tab bar of a real phone, together, which the fixture does not draw. */
const CHROME = 120;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const ROWS = '[aria-label="All items"] .list-row';

async function open(width: number, height: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  // A Sunday, the last day of a week: on a Monday the page rightly says "Sold today" (issue #1627).
  await page.clock.setFixedTime(new Date('2026-12-27T09:00:00Z'));
  await openLayout(page, 'layout/sales-all-items.html', page.locator(ROWS).first());
  await settle(page.locator(ROWS).first());
  return page;
}

describe.each([[360, 640], [393, 760], [412, 915]])('All items on a phone %ipx wide and %ipx high (#1616)', (width, height) => {
  it('shows the big amount and the first items without scrolling, never sideways', async () => {
    const page = await open(width, height);
    expect(await page.evaluate(() => window.scrollY), 'nothing scrolled').toBe(0);
    expect(await page.locator('.key-figure').innerText()).toContain('Sold this week');
    const first = await page.locator(ROWS).first().boundingBox();
    const third = await page.locator(ROWS).nth(2).boundingBox();
    expect((first?.y ?? height) + (first?.height ?? 0), 'the first item is inside the screen, under the bars').toBeLessThanOrEqual(height - CHROME);
    expect(third, 'the third item is drawn').not.toBeNull();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the page never scrolls sideways').toBeLessThanOrEqual(width);
    await page.close();
  });

  it('draws each item as its name, the quantity and profit under it, and one amount on the right in tabular figures', async () => {
    const page = await open(width, height);
    const rows = await page.locator(ROWS).evaluateAll((els) =>
      els.map((el) => {
        const box = el.getBoundingClientRect();
        const title = el.querySelector<HTMLElement>('.list-row-title');
        const meta = el.querySelector<HTMLElement>('.list-row-meta');
        const amounts = el.querySelectorAll<HTMLElement>('.list-row-amount');
        const amount = amounts[0];
        const line = amount ? parseFloat(getComputedStyle(amount).lineHeight) || parseFloat(getComputedStyle(amount).fontSize) * 1.5 : 0;
        return {
          height: box.height, right: box.right, amounts: amounts.length,
          titleLines: title ? Math.round(title.getBoundingClientRect().height / (parseFloat(getComputedStyle(title).lineHeight) || 20)) : 0,
          metaBelowTitle: meta && title ? meta.getBoundingClientRect().top >= title.getBoundingClientRect().bottom - 1 : false,
          meta: meta?.textContent ?? '',
          amountOneLine: amount ? amount.getBoundingClientRect().height <= line * 1.5 : false,
          amountInside: amount ? amount.getBoundingClientRect().right <= box.right + 0.5 : false,
          tabular: amount ? getComputedStyle(amount).fontVariantNumeric.includes('tabular-nums') : false,
        };
      }),
    );
    expect(rows.length, 'the twelve items').toBe(12);
    expect(rows[0]?.meta).toBe('1250.5 sold, profit UGX 123,455,789');
    for (const r of rows) {
      expect(r.right, 'inside the phone').toBeLessThanOrEqual(width);
      expect(r.amounts, 'one amount per row').toBe(1);
      expect(r.metaBelowTitle, 'the quantity sits under the name').toBe(true);
      expect(r.amountOneLine, 'the amount never wraps').toBe(true);
      expect(r.amountInside, 'the amount is inside the row').toBe(true);
      expect(r.tabular, 'tabular figures').toBe(true);
      if (r.titleLines <= 1) expect(r.height, 'at most 72px unless the name wraps').toBeLessThanOrEqual(72);
    }
    await page.close();
  });
});
