import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The shop list of the sales reports (issue #975) in a real browser. On a phone 360, 390 and 412 wide: a row of chips, each a
// 48px target with the shop's name and its total under it, 8px apart, scrolling inside its own row so the page never scrolls
// sideways; one border width all round and no gradient; totals in tabular figures as "UGX 125,000". On a laptop 1366 wide: a rail
// at the left of the report, one 48px row per shop with the total beside the name. The page is layout/shop-rail.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(width: number, extra = ''): Promise<Page> {
  const phone = width < 720;
  const page = await browser.newPage({ viewport: { width, height: phone ? 860 : 800 }, hasTouch: phone, isMobile: phone });
  await openLayout(page, `layout/shop-rail.html${extra}`, page.locator('.shop-chip').first());
  await settle(page.locator('.shop-rail'));
  return page;
}

const chips = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.shop-chip')].map((c) => {
      const box = c.getBoundingClientRect();
      const s = getComputedStyle(c);
      const name = c.querySelector<HTMLElement>('.shop-chip-name')?.getBoundingClientRect();
      const total = c.querySelector<HTMLElement>('.shop-chip-total');
      return {
        left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height,
        nameBottom: name?.bottom ?? 0, nameRight: name?.right ?? 0,
        totalTop: total?.getBoundingClientRect().top ?? 0, totalLeft: total?.getBoundingClientRect().left ?? 0,
        total: total?.textContent ?? '',
        tabular: total ? getComputedStyle(total).fontVariantNumeric.includes('tabular-nums') : false,
        edges: new Set([s.borderLeftWidth, s.borderRightWidth, s.borderTopWidth, s.borderBottomWidth]).size,
        gradient: s.backgroundImage !== 'none',
      };
    }),
  );

const pageWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

describe.each([360, 390, 412])('the shop list on a phone %ipx wide (#975)', (width) => {
  it('is a row of 48px chips 8px apart, the total under the name, inside its own scrolling row', async () => {
    const page = await open(width);
    expect(await pageWidth(page), 'the page never scrolls sideways').toBeLessThanOrEqual(width);
    const all = await chips(page);
    expect(all.map((c) => c.total)).toEqual(['UGX 987,854,321', 'UGX 125,000', 'UGX 987,654,321', 'UGX 0', 'UGX 75,000']);
    for (const c of all) {
      expect(c.height, '48px target').toBeGreaterThanOrEqual(48);
      expect(c.width, '48px target').toBeGreaterThanOrEqual(48);
      expect(c.totalTop, 'the total under the name').toBeGreaterThanOrEqual(c.nameBottom - 1);
      expect(c.tabular, 'tabular figures').toBe(true);
      expect(c.edges, 'no coloured edge stripe: one border width all round').toBe(1);
      expect(c.gradient, 'no gradient').toBe(false);
      expect(Math.round(c.top), 'one row').toBe(Math.round(all[0]?.top ?? 0));
    }
    all.slice(1).forEach((c, i) => expect(Math.round(c.left - (all[i]?.right ?? 0)), '8px between chips').toBeGreaterThanOrEqual(8));
    const railBox = await page.locator('.shop-rail').boundingBox();
    expect((railBox?.x ?? 0) + (railBox?.width ?? 0), 'the row inside the phone').toBeLessThanOrEqual(width);
    // The last shop is reached by scrolling the row, not the page.
    await page.locator('.shop-chip').last().scrollIntoViewIfNeeded();
    expect(await pageWidth(page)).toBeLessThanOrEqual(width);
    const last = await page.locator('.shop-chip').last().boundingBox();
    expect((last?.x ?? 0) + (last?.width ?? 0)).toBeLessThanOrEqual(width + 0.5);
    await page.close();
  });

  it('switches to profit with a 48px switch and keeps the report inside the phone', async () => {
    const page = await open(width);
    const profit = page.getByRole('radio', { name: 'Profit' });
    expect((await profit.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
    await profit.click();
    await page.locator('.phone-rows-heads', { hasText: 'Profit' }).first().waitFor();
    await settle(page.locator('.shop-rail'));
    expect((await chips(page)).map((c) => c.total)).toEqual(['UGX 123,511,789', 'UGX 40,000', 'UGX 123,456,789', 'UGX 0', 'UGX 15,000']);
    expect(await pageWidth(page), 'the page never scrolls sideways').toBeLessThanOrEqual(width);
    await page.locator('.shop-chip').nth(1).click();
    expect(await page.locator('.shop-chip').nth(1).getAttribute('aria-pressed')).toBe('true');
    await page.close();
  });
});

describe('the shop list on a laptop 1366px wide (#975)', () => {
  it('is a rail at the left of the report, one 48px row per shop with the total beside the name', async () => {
    const page = await open(1366, '?view=profit');
    expect(await pageWidth(page)).toBeLessThanOrEqual(1366);
    const all = await chips(page);
    const report = await page.locator('.shop-split-main').boundingBox();
    all.forEach((c, i) => {
      expect(c.height, '48px target').toBeGreaterThanOrEqual(48);
      expect(c.right, 'the rail left of the report').toBeLessThanOrEqual(report?.x ?? 0);
      expect(Math.round(c.left), 'one column').toBe(Math.round(all[0]?.left ?? 0));
      expect(c.totalLeft, 'the total beside the name').toBeGreaterThanOrEqual(c.nameRight);
      if (i > 0) expect(Math.round(c.top - (all[i - 1]?.bottom ?? 0)), '8px between rows').toBeGreaterThanOrEqual(8);
    });
    await page.close();
  });
});
