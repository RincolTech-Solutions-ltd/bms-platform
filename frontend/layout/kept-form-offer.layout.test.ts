import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The offer of an unfinished new member or new loan application (issue #1013) in Chromium on a phone 360 and 412 wide, also with
// the large text setting: the words wrap inside the phone, nothing is cut off, the page never scrolls sideways, and Continue and
// Start again are full width targets of at least 48px, one under the other. The page is layout/kept-form-offer.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const CASES = [
  { name: 'a new member, with the line about photos', query: 'member', words: /You have an unfinished new member from \d\d:\d\d\. Continue or start again\?/, photos: true },
  { name: 'a new loan application', query: 'loan', words: /You have an unfinished new loan application from \d\d:\d\d\. Continue or start again\?/, photos: false },
];

for (const width of [360, 412]) {
  for (const font of [1, 1.5]) {
    describe(`the offer of an unfinished form at ${width}px, text ${font}x (#1013)`, () => {
      for (const c of CASES) {
        it(`${c.name}: wraps inside the phone, nothing cut off, no sideways scroll, two 48px buttons`, async () => {
          const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
          const offer = page.getByTestId('kept-form-offer');
          await openLayout(page, `layout/kept-form-offer.html?case=${c.query}&font=${font}`, offer);
          await settle(offer);
          expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
          expect(await offer.textContent()).toMatch(c.words);
          expect(/ID photos are not kept/.test((await offer.textContent()) ?? '')).toBe(c.photos);
          const fits = await offer.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return { left: rect.left, right: rect.right, scroll: el.scrollWidth, client: el.clientWidth };
          });
          expect(fits.left).toBeGreaterThanOrEqual(0);
          expect(fits.right).toBeLessThanOrEqual(width);
          expect(fits.scroll).toBeLessThanOrEqual(fits.client);
          const keep = await page.getByRole('button', { name: 'Continue' }).boundingBox();
          const again = await page.getByRole('button', { name: 'Start again' }).boundingBox();
          for (const box of [keep, again]) {
            expect(box && box.height >= 48 && box.x >= 0 && box.x + box.width <= width, JSON.stringify(box)).toBe(true);
          }
          // One under the other, so neither is hit by mistake for the other.
          expect(keep && again && again.y >= keep.y + keep.height).toBe(true);
          await page.close();
        });
      }
    });
  }
}
