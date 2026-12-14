import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Buy stock with the supplier last (issue #1045), in Chromium on phones 360 and 412 wide: the Supplier field sits under the
// lines and the total, right above Save; a press of Save with no supplier shows "Choose the supplier." under the field and
// brings the field into view above the stuck Save bar, never under it. The field, its message and Save stay inside the phone,
// the field and Save (which carries the total) are big enough to tap, and nothing scrolls sideways. Since issue #1049 the field is
// the shared data picker (its button is #supplier-open): it opens to the whole phone, lists every supplier A to Z in 48px rows
// with + Add a supplier last, and a tap chooses one. The page is layout/supplier-last.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe.each([360, 412])('the supplier last on Buy stock at %ipx (#1045)', (width) => {
  it('stands after the lines and right above Save, and on Save says what is missing in view', async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/supplier-last.html', page.locator('#supplier-open'));
    const supplier = page.locator('#supplier-open');
    const save = page.getByRole('button', { name: 'Save the purchase' });
    await settle(supplier);
    expect(await page.getByText('Choose the supplier.').count()).toBe(0);

    // In the page's flow the Supplier comes after the last line and the total.
    const lastLine = await page.locator('.line-card').last().boundingBox();
    const total = await page.getByTestId('restock-total').boundingBox();
    const field = await supplier.boundingBox();
    expect(field!.y).toBeGreaterThan(lastLine!.y + lastLine!.height - 1);
    expect(field!.y).toBeGreaterThan(total!.y + total!.height - 1);

    await save.click();
    const message = page.locator('#supplier-error');
    await message.waitFor();
    expect(await message.textContent()).toBe('Choose the supplier.');
    await settle(message);
    // The field has the focus and is in view above the Save bar stuck to the bottom of the phone.
    expect(await supplier.evaluate((el) => el === document.activeElement)).toBe(true);
    const [box, text, bar] = [await supplier.boundingBox(), await message.boundingBox(), await page.locator('.action-bar').boundingBox()];
    expect(box!.y, 'field top').toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height, 'field above the bar').toBeLessThanOrEqual(bar!.y + 1);
    for (const [what, b] of [['field', box], ['message', text]] as const) expect(b!.x >= 0 && b!.x + b!.width <= width, what).toBe(true);
    // docs/ui-rules.md rule 12: the field and Save are at least 48px high, Save full width in its bar.
    expect(box!.height, 'field').toBeGreaterThanOrEqual(48);
    const button = await save.boundingBox();
    expect(button!.height, 'Save').toBeGreaterThanOrEqual(48);
    expect(button!.x >= 0 && button!.x + button!.width <= width, 'Save').toBe(true);

    // Save carries the live total cost (rule 6), inside the phone.
    expect(await save.locator('.sale-bar-amount').textContent()).toMatch(/^UGX [1-9]/);

    // Chosen, the message goes; a long name stays inside the field.
    await supplier.click();
    await page.getByRole('option', { name: /^Test Supplier 01/ }).click();
    await expect.poll(() => page.locator('#supplier-error').count()).toBe(0);
    const chosen = await supplier.boundingBox();
    expect(chosen!.x + chosen!.width, 'chosen field').toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });

  it('opens the supplier picker to the whole phone, A to Z in 48px rows, with + Add a supplier last (#1049)', async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/supplier-last.html', page.locator('#supplier-open'));
    const supplier = page.locator('#supplier-open');
    await settle(supplier);
    expect(await supplier.textContent(), 'none chosen at open').toBe('Choose the supplier');
    await supplier.click();
    const dialog = page.getByRole('dialog', { name: 'Supplier' });
    await settle(dialog);
    const screenBox = await dialog.boundingBox();
    expect(screenBox?.width, 'the picker is the phone wide').toBe(width);
    expect(screenBox?.height, 'and the phone tall').toBe(800);
    const opts = page.getByRole('option');
    expect(await opts.allTextContents()).toEqual(['Test Alpha Depot', 'Test Supplier 01 Wholesale Traders of the Kampala Road Market', 'Test Supplier 02', '+ Add a supplier']);
    const rows = await opts.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { h: r.height, left: r.left, right: r.right, over: e.scrollWidth > e.clientWidth + 1 }; }));
    for (const r of rows) {
      expect(r.h, 'a 48px row').toBeGreaterThanOrEqual(47.5);
      expect(r.left).toBeGreaterThanOrEqual(0);
      expect(r.right).toBeLessThanOrEqual(width + 0.5);
      expect(r.over, 'a long name wraps inside its row').toBe(false);
    }
    const box = page.getByRole('combobox', { name: 'Supplier' });
    expect((await box.boundingBox())?.height ?? 0, 'the search box').toBeGreaterThanOrEqual(47.5);
    expect((await page.getByRole('button', { name: 'Back' }).boundingBox())?.height ?? 0, 'Back').toBeGreaterThanOrEqual(47.5);
    await box.fill('alpha');
    await expect.poll(() => opts.allTextContents()).toEqual(['Test Alpha Depot', '+ Add a supplier']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no sideways scroll open').toBeLessThanOrEqual(width);
    await page.close();
  });
});
