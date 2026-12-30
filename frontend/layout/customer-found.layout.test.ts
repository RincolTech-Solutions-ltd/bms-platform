import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The question about a customer found with another phone (issue #1756) on a phone: inside the page, both answers a full tap tall.

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

describe.each([[360, 1, 'light'], [360, 1, 'dark'], [360, 1.5, 'light']] as const)('the found customer at %ipx, font scale %s, %s', (width, font, theme) => {
  it('fits the phone and offers both answers', async () => {
    const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/customer-found.html?font=${font}`, page.getByTestId('customer-found'));
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    const box = page.getByTestId('customer-found');
    await settle(box);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/found-${font}-${theme}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    // Clear of the field above it.
    const above = (await page.locator('#p').boundingBox())!;
    const outer = (await box.boundingBox())!;
    expect(outer.y).toBeGreaterThanOrEqual(above.y + above.height + 8);
    // Each number stands on one line, also in large text.
    expect(await box.locator('.one-line').evaluateAll((all) => all.map((n) => n.getClientRects().length))).toEqual([1, 1, 1]);
    for (const name of ['Use this customer', 'Add another customer']) {
      const b = (await box.getByRole('button', { name }).boundingBox())!;
      expect(b.height, name).toBeGreaterThanOrEqual(44);
      expect(b.x + b.width, name).toBeLessThanOrEqual(outer.x + outer.width);
    }
    await page.close();
  });
});
