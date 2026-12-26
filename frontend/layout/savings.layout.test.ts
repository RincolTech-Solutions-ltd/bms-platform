import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// The savings form of a salesperson with the owner's setting on (issue #768, ADR-115), in Chromium on a phone 412 wide: the
// suggestion shows in tabular figures, written as "UGX 1,000", the amount field fits, nothing scrolls sideways, and neither the
// profit, the expenses nor the most the day allows appear. The page is layout/savings.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 412;

describe('the savings form of a salesperson at 412px (#768)', () => {
  it('shows the suggestion inside the phone, in tabular figures, and no cap, profit or expenses', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/savings.html', page.locator('#savings-amount'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    expect(await page.locator('.key-figure-value').textContent()).toBe('UGX 240,000');
    expect(await page.getByText(/The most you can save|Available to save/).count()).toBe(0);
    const tabular = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.key-figure-value')].map((e) => getComputedStyle(e).fontVariantNumeric),
    );
    expect(tabular.length).toBe(1);
    expect(tabular.every((v) => v.includes('tabular-nums'))).toBe(true);
    const field = await page.locator('#savings-amount').boundingBox();
    expect(field && field.x >= 0 && field.x + field.width <= WIDTH).toBe(true);
    const text = (await page.locator('main').textContent()) ?? '';
    expect(text).not.toMatch(/Profit|Expenses for the day/);
    await page.close();
  });

  // JUSTIFICATION-A3: the 412px case for sales staff that issue #799 asks for, beside the #768 case.
  it("as sales staff with the owner's switch on (#799, #827): the form and every month's savings grouped with totals fit, no void, no profit", async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/savings.html?sales', page.getByText('Saved so far'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    expect(await page.locator('.key-figure-value').allTextContents()).toEqual(['UGX 240,000', 'UGX 1,600,000']);
    expect(await page.getByRole('button', { name: /November 2026\s*UGX 1,350,000/ }).count()).toBe(1);
    expect(await page.getByRole('button', { name: /October 2026\s*UGX 250,000/ }).count()).toBe(1);
    expect(await page.getByRole('button', { name: /Void/ }).count()).toBe(0);
    const month = page.getByRole('button', { name: /November 2026/ });
    await month.click();
    await page.getByRole('heading', { name: /Test Seller 01/ }).first().waitFor();
    for (const line of await page.locator('.savings-total:visible, .savings-shop .list-row, .savings-shop .rt-figures:visible').all()) {
      const box = await line.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= WIDTH).toBe(true);
    }
    // A month opens and closes with a 48px target; every amount is in tabular figures.
    expect((await month.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
    const amounts = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.savings-total .num, .savings-shop dd')].map((e) => getComputedStyle(e).fontVariantNumeric),
    );
    expect(amounts.length).toBeGreaterThan(5);
    expect(amounts.every((v) => v.includes('tabular-nums'))).toBe(true);
    const text = (await page.locator('main').textContent()) ?? '';
    expect(text).not.toMatch(/Profit|Expenses for the day|Available to save/);
    await page.close();
  });
});
