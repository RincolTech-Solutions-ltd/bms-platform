import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// A price list's prices laid out in Chromium (issue #1077): on a phone 412 wide each price is a card (item, unit, from quantity,
// price, first day, status, End) with no frame round the cards (issue #1081), and the page never scrolls sideways; from 601px
// the table is back. SHOT=1 writes the 412px screenshot.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe('A price list on a phone, issue #1077', () => {
  it('shows one card per price and no sideways scroll at 412px', async () => {
    const page = await browser.newPage({ viewport: { width: 412, height: 900 }, deviceScaleFactor: process.env.SHOT === '1' ? 2 : 1, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/price-list-cards.html', page.getByRole('button', { name: 'Prices in Test Wholesale' }));
    await page.getByRole('button', { name: 'Prices in Test Wholesale' }).click();
    await settle(page.locator('.price-cards'));
    expect(await page.locator('table').count(), 'a table on the phone').toBe(0);
    expect(await page.locator('.price-card').count()).toBe(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(412);
    const first = page.locator('.price-card').first();
    await expect.poll(() => first.textContent()).toContain('Below the lowest allowed price (UGX 105,000)');
    for (const words of ['Roll', 'Any quantity', 'UGX 100,000', 'First day', '13 Dec 2026', 'In force', 'End']) expect(await first.textContent()).toContain(words);
    // Issue #1081: each card has its own border, so the list round them draws none (no double border).
    const frame = await page.locator('.price-cards').evaluate((e) => { const c = getComputedStyle(e); return [c.borderTopWidth, c.borderLeftWidth, c.paddingLeft]; });
    expect(frame, 'border and padding of the list round the cards').toEqual(['0px', '0px', '0px']);
    expect(await first.evaluate((e) => getComputedStyle(e).borderTopWidth), 'the card keeps its own border').toBe('1px');
    const over = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.price-card, .price-card *')].filter((e) => e.getBoundingClientRect().right > 412 + 0.5).map((e) => e.className || e.tagName));
    expect(over, 'past the right edge').toEqual([]);
    if (process.env.SHOT === '1') {
      await page.locator('[aria-label="Prices in Test Wholesale"] h2').scrollIntoViewIfNeeded();
      await page.screenshot({ path: '../docs/ui/price-list-cards-1081/price-list-cards-412.png', fullPage: true });
    }
    await page.close();
  });

  // Issue #1088: the price lists themselves are cards too, each with one 1px border and no frame round the list.
  it('draws one 1px border round each price list card, and none round the list of them', async () => {
    const page = await browser.newPage({ viewport: { width: 412, height: 900 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/price-list-cards.html', page.getByRole('button', { name: 'Prices in Test Wholesale' }));
    await settle(page.locator('.price-list-cards'));
    const frame = await page.locator('.price-list-cards').evaluate((e) => { const c = getComputedStyle(e); return [c.borderTopWidth, c.borderLeftWidth, c.paddingLeft, c.backgroundColor]; });
    expect(frame, 'border, padding and background of the list round the cards').toEqual(['0px', '0px', '0px', 'rgba(0, 0, 0, 0)']);
    const card = await page.getByTestId('price-list-card').first().evaluate((e) => { const c = getComputedStyle(e); return [c.borderTopWidth, c.borderLeftWidth, c.borderRightWidth, c.borderBottomWidth]; });
    expect(card, 'the card keeps one 1px border on every side').toEqual(['1px', '1px', '1px', '1px']);
    await page.close();
  });

  it('keeps the table from 601px', async () => {
    const page = await browser.newPage({ viewport: { width: 601, height: 900 } });
    await openLayout(page, 'layout/price-list-cards.html', page.getByRole('button', { name: 'Prices in Test Wholesale' }));
    await page.getByRole('button', { name: 'Prices in Test Wholesale' }).click();
    await settle(page.locator('table'));
    expect(await page.locator('.price-card').count()).toBe(0);
    expect(await page.locator('tr[data-testid="price-item"]').count()).toBe(3);
    await page.close();
  });
});
