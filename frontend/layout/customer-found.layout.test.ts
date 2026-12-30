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

describe.each([[360, 1, 'light'], [360, 1, 'dark'], [360, 1.5, 'light']] as const)('the found customer at %ipx, font scale %s, %s', (width, font, colorScheme) => {
  it('fits the phone and offers both answers', async () => {
    const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true, colorScheme });
    await openLayout(page, `layout/customer-found.html?font=${font}`, page.getByTestId('customer-found'));
    const box = page.getByTestId('customer-found');
    await settle(box);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/found-${font}-${colorScheme}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const outer = (await box.boundingBox())!;
    for (const name of ['Use this customer', 'Add another with 0701 000 222']) {
      const b = (await box.getByRole('button', { name }).boundingBox())!;
      expect(b.height, name).toBeGreaterThanOrEqual(44);
      expect(b.x + b.width, name).toBeLessThanOrEqual(outer.x + outer.width);
    }
    await page.close();
  });
});
