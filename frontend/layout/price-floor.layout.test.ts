import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The minimum profit floor's field error on Record sale (issue #1022) on a phone 360 and 412 wide, at the default
// and a large font size: the red line under the Selling price box fits inside the screen, and the quantity and
// price boxes stay 48px with it showing. The page is layout/price-floor.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe.each([360, 412])('The price floor error on Record sale at %ipx (#1022)', (width) => {
  it.each([1, 1.5])('fits the red line under the price box inside the screen, font scale %s', async (font) => {
    const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/price-floor.html?font=${font}`, page.getByTestId('price-floor-0'));
    await settle(page.getByTestId('price-floor-0'));

    const error = await page.getByTestId('price-floor-0').boundingBox();
    expect(error && error.x >= 0 && error.x + error.width <= width, 'the floor error').toBe(true);

    const price = await page.getByLabel('Selling price').boundingBox();
    expect(price, 'the price box').toBeTruthy();
    expect(error!.y, 'the error sits under the price box').toBeGreaterThanOrEqual(price!.y + price!.height - 1);

    for (const label of ['Quantity (pieces)', 'Selling price']) {
      const box = await page.getByLabel(label).boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= width, label).toBe(true);
      expect(box!.height, label).toBeGreaterThanOrEqual(48);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});
