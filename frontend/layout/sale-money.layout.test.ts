import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The Sell screen's line card and sale bar (issue #1021 point 5, ADR-141) in Chromium on a phone 360 and 412 wide: a
// nine-figure grouped selling price and the sale bar's own grouped total both fit inside the phone, nothing scrolls
// sideways, and the price field and the Record sale button are both 48px tap targets. The page is layout/sale-money.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function inside(page: Page, selector: string, width: number) {
  const box = await page.locator(selector).first().boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= width, selector).toBe(true);
  return box;
}

describe.each([360, 412])('the Sell screen at %ipx (#1021)', (width) => {
  it('fits a nine-figure grouped price and the sale bar total inside the phone, with 48px targets', async () => {
    const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/sale-money.html', page.getByRole('button', { name: /edit price$/ }));
    // The amount and the quantity are on one line; the price opens from the amount (issue #1502).
    const amount = await inside(page, '.line-price', width);
    expect(amount!.height, 'the amount').toBeGreaterThanOrEqual(48);
    await page.getByRole('button', { name: /edit price$/ }).click();
    await settle(page.locator('.line-card'));

    expect(await page.getByLabel('Selling price').inputValue()).toBe('123,456,700');
    const priceBox = await inside(page, '#price-0', width);
    expect(priceBox!.height, 'Selling price').toBeGreaterThanOrEqual(48);

    const action = page.getByRole('button', { name: 'Record sale UGX 123,456,700' });
    const actionBox = await inside(page, '.action-bar .rt-primary', width);
    expect(actionBox!.height, 'Record sale').toBeGreaterThanOrEqual(48);
    expect(await action.textContent()).toContain('123,456,700');

    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});
