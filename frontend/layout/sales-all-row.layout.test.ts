import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The All row above a day's categories (issue #1018) in a real browser, on a phone 360, 390 and 412 wide: a ListRow of at
// least 56px (issue #1062) as wide as the categories beside it, one border width all round and no gradient (no coloured edge stripe), the money in tabular
// figures, the page never scrolling sideways even with a long item and category name. Open, its lines stack quantity, price,
// time and payment under the item name, with no Qty, Day or Paid by column (issue #1060: the lines the end of the chain opens onto). The page is layout/sales-all-row.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(width: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: 860 }, hasTouch: true, isMobile: true });
  await openLayout(page, 'layout/sales-all-row.html', page.locator('.rt-drill-list .list-row').first());
  await settle(page.locator('table'));
  return page;
}

const pageWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

describe.each([360, 390, 412])('the All row above a day\'s categories on a phone %ipx wide (#1018)', (width) => {
  it('draws a 56px row, one border all round, no gradient, tabular figures, and the page never scrolls sideways', async () => {
    const page = await open(width);
    expect(await pageWidth(page), 'the page never scrolls sideways').toBeLessThanOrEqual(width);
    const heads = await page.locator('.rt-drill-list .list-row').evaluateAll((els) =>
      els.map((el) => {
        const box = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return {
          height: box.height, right: box.right, text: el.textContent ?? '',
          tabular: getComputedStyle(el.querySelector('.list-row-amount') as HTMLElement).fontVariantNumeric.includes('tabular-nums'),
          edges: new Set([s.borderLeftWidth, s.borderRightWidth, s.borderTopWidth, s.borderBottomWidth]).size,
          gradient: s.backgroundImage !== 'none',
        };
      }),
    );
    expect(heads).toHaveLength(2); // All, then the category beside it.
    const all = heads.find((h) => h.text.startsWith('All'));
    expect(all, 'the All head is drawn').toBeTruthy();
    for (const h of heads) {
      expect(h.height, 'at least 56px, the catalogue\'s row (issue #1062)').toBeGreaterThanOrEqual(56);
      expect(h.right, 'inside the phone').toBeLessThanOrEqual(width);
      expect(h.tabular, 'tabular figures').toBe(true);
      expect(h.edges, 'no coloured edge stripe: one border width all round').toBe(1);
      expect(h.gradient, 'no gradient').toBe(false);
    }
    expect(all?.text).toContain('UGX 45,000');
    await page.close();
  });

  it('stacks quantity, price, time and payment under the item name, with no Qty, Time or Paid by column', async () => {
    const page = await open(width);
    const headers = await page.locator('th').evaluateAll((els) => els.map((el) => el.textContent ?? ''));
    expect(headers, 'Qty, Unit price, Time and Paid by fold into the item cell').not.toContain('Qty');
    expect(headers).not.toContain('Time');
    expect(headers).not.toContain('Day');
    expect(headers).not.toContain('Paid by');
    expect(await pageWidth(page), 'the page never scrolls sideways, even with a long item name').toBeLessThanOrEqual(width);
    const firstRow = page.locator('tbody tr').first();
    expect(await firstRow.locator('td').count(), 'the item cell and the Total only').toBe(2);
    expect(await firstRow.innerText()).toContain('UGX 30,000');
    await page.close();
  });
});
