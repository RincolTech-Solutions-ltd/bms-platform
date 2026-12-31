import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The All row above a day's categories (issue #1018) in a real browser, on a phone 360, 390 and 412 wide: a ListRow of at
// least 56px (issue #1062) as wide as the categories beside it, one border width all round and no gradient (no coloured edge stripe), the money in tabular
// figures, the page never scrolling sideways even with a long item and category name. Open, its lines have the item and
// the total on the first line, and quantity, price, day and payment under it (issues #1060 and #1795: the lines the end of the chain opens onto). The page is layout/sales-all-row.html.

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

  it('puts the total beside the item name, and quantity, price, day and payment under it, with no head of columns', async () => {
    const page = await open(width);
    expect(await pageWidth(page), 'the page never scrolls sideways, even with a long item name').toBeLessThanOrEqual(width);
    const row = page.locator('.line-table tbody tr').first();
    const box = async (cell: string) => {
      const b = await row.locator(cell).first().boundingBox();
      if (!b) throw new Error(`${cell} is not drawn`);
      return { top: b.y, bottom: b.y + b.height, right: b.x + b.width };
    };
    const [item, qty, price, total, more] = [await box('.lt-item'), await box('.lt-qty'), await box('.lt-price'), await box('.lt-total'), await box('.lt-more')];
    expect(Math.abs(total.top - item.top), 'the total starts on the first line').toBeLessThanOrEqual(6);
    expect(total.right, 'inside the phone').toBeLessThanOrEqual(width);
    expect(qty.top, 'how many, under the name').toBeGreaterThanOrEqual(item.bottom - 1);
    expect(Math.abs(price.top - qty.top), 'the price of one beside how many').toBeLessThanOrEqual(2);
    expect(more.top, 'the day under those').toBeGreaterThanOrEqual(qty.bottom - 1);
    expect(await row.locator('.lt-total').innerText()).toContain('UGX 30,000');
    const head = await page.locator('.line-table thead').boundingBox();
    expect(head === null || head.height <= 1, 'the head is for a screen reader only').toBe(true);
    await page.close();
  });
});
