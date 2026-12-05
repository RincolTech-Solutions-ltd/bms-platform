import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The minimum profit floor on Edit this sale (issue #1022) on a phone 360 and 412 wide: the red field error under
// the Selling price box, and the confirm panel that replaces Save the corrected sale and Keep the sale as it is for
// a holder of retail.price.below_cost, both fit the phone with every button still 48px. The page is
// layout/edit-sale-floor.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

function inside(box: { x: number; width: number } | null, width: number): boolean {
  return box !== null && box.x >= 0 && box.x + box.width <= width;
}

describe.each([360, 412])('Edit this sale, the price floor, at %ipx (#1022)', (width) => {
  it('shows the field error under the price box, inside the screen', async () => {
    const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/edit-sale-floor.html', page.getByTestId('edit-price-floor-0'));
    await settle(page.getByTestId('edit-price-floor-0'));

    const error = await page.getByTestId('edit-price-floor-0').boundingBox();
    const price = await page.getByLabel('Selling price').boundingBox();
    expect(inside(error, width), 'the floor error').toBe(true);
    expect(error!.y, 'the error sits under the price box').toBeGreaterThanOrEqual(price!.y + price!.height - 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });

  it('shows the confirm panel in place of Save and Keep, every button still 48px', async () => {
    const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/edit-sale-floor.html?confirm=1', page.getByTestId('edit-confirm-below-floor'));
    await settle(page.getByTestId('edit-confirm-below-floor'));

    const panel = await page.getByTestId('edit-confirm-below-floor').boundingBox();
    expect(inside(panel, width), 'the confirm panel').toBe(true);
    for (const name of ['Sell below the buying price anyway', 'Cancel']) {
      const box = await page.getByRole('button', { name, exact: true }).boundingBox();
      expect(inside(box, width), name).toBe(true);
      expect(box!.height, name).toBeGreaterThanOrEqual(48);
    }
    expect(await page.getByRole('button', { name: 'Save the corrected sale' }).count(), 'Save is replaced, not just hidden').toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});
