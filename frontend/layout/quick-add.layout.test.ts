import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// Quick add laid out in Chromium (issue #642): on a phone 360, 390 and 412 wide, at the default and a large font size, the page
// never scrolls sideways and every field, its label, its control and its hint or error ends inside the form. Before the fix the
// photo's one uncut hint line widened the whole .stack column to 429px on a 412px phone. The page is layout/quick-add.html under
// the app's own stylesheets.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

// Issue #695: with cartons on, Yes and a carton of 24 fit a 412px phone and a laptop, and on the laptop every field keeps to the
// form's column. Issue #1161: the prices, each shop's box and what a carton costs fit too.
// JUSTIFICATION-A3: the issue moves Quick add onto the package rows; the check of the old carton field follows them.
describe.each([412, 1280])('Quick add in cartons at %ipx wide', (width) => {
  it('fits, with the package rows, the prices and each shop', async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, ...(width < 720 ? { hasTouch: true, isMobile: true } : {}) });
    await openLayout(page, 'layout/quick-add.html?packs=1', page.getByRole('radio', { name: 'Yes' }));
    await page.getByRole('radio', { name: 'Yes' }).click();
    await page.locator('#item-pack-unit-1').selectOption('u9');
    await page.fill('#item-pack-size-1', '24');
    // Issue #1161: the buying price per piece or per carton, side by side with the selling price, and one box per shop.
    await page.fill('#qa-cost', '1000');
    await page.getByTestId('package-cost').waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    const form = await page.evaluate(() => document.querySelector('form')?.getBoundingClientRect().right ?? Infinity);
    const shop = await page.evaluate(() => document.querySelector('[id^="qa-qty-"]')?.id ?? 'qa-qty-');
    for (const id of ['item-pack-unit-1', 'item-pack-size-1', 'qa-cost', 'qa-sell', shop]) {
      const box = await page.evaluate((x) => document.getElementById(x)?.getBoundingClientRect().toJSON(), id);
      expect(box?.right, id).toBeLessThanOrEqual(form + 0.5);
      expect(box?.height, `${id} is a 48px target`).toBeGreaterThanOrEqual(47.5);
    }
    await page.close();
  });
});

describe.each([360, 390, 412])('Quick add at %ipx wide', (width) => {
  it.each([1, 2])('fits the phone at font scale %i, before and after Add shows the errors', async (font) => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/quick-add.html?font=${font}`, page.locator('#qa-name'));
    for (const step of ['open', 'after Add'] as const) {
      if (step === 'after Add') {
        await page.getByRole('button', { name: 'Add', exact: true }).click();
        await page.locator('#qa-name-error').waitFor();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `page width, ${step}`).toBeLessThanOrEqual(width);
      const form = await page.evaluate(() => document.querySelector('form')?.getBoundingClientRect().right ?? Infinity);
      expect(form, `form, ${step}`).toBeLessThanOrEqual(width + 0.5);
      const parts = await page.evaluate(() =>
        [...document.querySelectorAll('form .field, form .field > *, form .photo-choice, form .hint')].map((e) => ({
          what: `${e.tagName.toLowerCase()}.${e.className} ${e.id}`.trim(),
          right: e.getBoundingClientRect().right,
        })),
      );
      expect(parts.length).toBeGreaterThan(10);
      for (const part of parts) expect(part.right, `${part.what}, ${step}`).toBeLessThanOrEqual(form + 0.5);
      // Every hint's text fits its own box (issue #642 review): it wraps rather than running out sideways.
      const hints = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('form .hint')].map((e) => ({ text: e.textContent ?? '', over: e.scrollWidth - e.clientWidth })),
      );
      expect(hints.some((h) => h.text.startsWith('A PNG, JPEG or WebP'))).toBe(true);
      for (const hint of hints) expect(hint.over, `${hint.text}, ${step}`).toBeLessThanOrEqual(0);
    }
    await page.close();
  });
});
