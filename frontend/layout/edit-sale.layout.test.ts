import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Edit this sale (issue #1010) in Chromium on a phone 360 and 412 wide, at the default and a large font size: every field, the
// review line and both buttons fit inside the phone, nothing scrolls sideways, and every control is big enough to tap (docs/ui-rules.md
// rule 12). The page is layout/edit-sale.html.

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
}

describe.each([360, 412])('Edit this sale at %ipx (#1010)', (width) => {
  it.each([1, 1.5])('fits the form inside the phone with every control at least 48px high, font scale %s', async (font) => {
    const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/edit-sale.html', page.locator('form[aria-label="Edit this sale"]'));
    await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; }, font);
    await settle(page.locator('form[aria-label="Edit this sale"]'));

    for (const selector of ['form[aria-label="Edit this sale"]', '[data-testid="edit-line-1"]', '[data-testid="edit-line-2"]', '[data-testid="edit-sale-review"]']) {
      await inside(page, selector, width);
    }
    for (const label of ['Quantity', 'Selling price', 'Why is it being changed?']) {
      const fields = page.getByLabel(label, { exact: true });
      expect(await fields.count(), label).toBeGreaterThan(0);
      for (let i = 0; i < (await fields.count()); i++) {
        const box = await fields.nth(i).boundingBox();
        expect(box && box.x >= 0 && box.x + box.width <= width, label).toBe(true);
        expect(box!.height, label).toBeGreaterThanOrEqual(48);
      }
    }
    // How it is paid is one row of choices (issue #1507), each one big enough to tap.
    const ways = page.getByRole('radiogroup', { name: 'How is it paid?', exact: true }).getByRole('radio');
    expect(await ways.count(), 'ways to pay').toBe(3);
    for (const way of await ways.all()) {
      const box = await way.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= width, 'a way to pay').toBe(true);
      expect(box!.height, 'a way to pay').toBeGreaterThanOrEqual(48);
    }
    // Issue #1021 point 5, a later review's must-fix 1: line 2's price shows grouped, the same nine-figure stress
    // value sale-money.layout.test.ts checks for the Sell screen, not only that the field's box fits.
    expect(await page.getByLabel('Selling price', { exact: true }).nth(1).inputValue()).toBe('123,456,700');
    // The main button carries the new total after its words (issue #1506).
    for (const name of [/^Save the corrected sale/, /^Keep the sale as it is$/]) {
      const box = await page.getByRole('button', { name }).boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= width, String(name)).toBe(true);
      expect(box!.height, String(name)).toBeGreaterThanOrEqual(48);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});
