import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// The line under Suggested savings (issue #1001) in Chromium on a phone 360 and 412 wide, for the three cases: it wraps inside the
// phone, is not cut off, the page never scrolls sideways, the figures are tabular, and the link to the day's expenses is a 48px
// target. The page is layout/savings-why.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const CASES = [
  { name: 'something to save', query: 'some', text: 'Profit UGX 146,100, minus expenses UGX 20,000 = UGX 126,100. 50% of profit after expenses is UGX 63,050.', link: false },
  { name: 'nothing, because expenses are at least the profit', query: 'nothing', text: 'Nothing to suggest today. Profit UGX 146,100 is less than expenses UGX 435,000.', link: true },
  { name: 'no sales yet', query: 'none', text: 'No sales recorded today yet.', link: false },
];

for (const width of [360, 412]) {
  describe(`the explanation of the suggestion at ${width}px (#1001)`, () => {
    for (const c of CASES) {
      it(`${c.name}: wraps inside the phone, nothing cut off, no sideways scroll`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
        await openLayout(page, `layout/savings-why.html?case=${c.query}`, page.getByTestId('suggestion-why'));
        expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
        const box = page.getByTestId('suggestion-why');
        expect(await box.textContent()).toContain(c.text);
        const fits = await box.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return { left: rect.left, right: rect.right, scroll: el.scrollWidth, client: el.clientWidth, tabular: getComputedStyle(el).fontVariantNumeric };
        });
        expect(fits.left).toBeGreaterThanOrEqual(0);
        expect(fits.right).toBeLessThanOrEqual(width);
        expect(fits.scroll).toBeLessThanOrEqual(fits.client);
        expect(fits.tabular).toContain('tabular-nums');
        const link = page.getByRole('link', { name: /See today's expenses/ });
        expect(await link.count()).toBe(c.link ? 1 : 0);
        if (c.link) {
          const lb = await link.boundingBox();
          expect(lb && lb.height >= 48 && lb.x >= 0 && lb.x + lb.width <= width).toBe(true);
        }
        await page.close();
      });
    }
  });
}
