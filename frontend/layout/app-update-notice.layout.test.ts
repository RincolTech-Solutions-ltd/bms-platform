import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The two persistent notices of #1031 (ADR-088 amended) in Chromium on a phone 360 and 412 wide, at the default and a large
// text setting: "A new version is ready" with its Update now button, and "This screen could not open" with its Load the page
// again button, built as one Toast by AutoUpdateLayer (docs/ui-rules.md rule 32). The words wrap inside the phone, nothing
// scrolls sideways, and the button is a 48px tall target on screen. The page is layout/app-update-notice.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const CASES = [
  { name: 'a new version is ready', query: 'notice', words: 'A new version is ready. It starts when you are not busy.', button: 'Update now' },
  { name: 'this screen could not open', query: 'preload-error', words: 'This screen could not open.', button: 'Load the page again' },
  // The longest words of a notice, after the first tap (issue #1695).
  { name: 'unsaved work may be lost', query: 'unsaved', words: 'The app must load again to open this page. Anything you have not saved may be lost.', button: 'Load the page again', tap: true, under: true },
  { name: 'a save has no answer yet', query: 'no-answer', words: 'A save has no answer yet. Check it first, or tap Update now again.', button: 'Update now', tap: true },
];

for (const width of [360, 412]) {
  for (const font of [1, 1.5]) {
    describe(`the app update notices at ${width}px, text ${font}x (#1031)`, () => {
      for (const c of CASES) {
        it(`${c.name}: wraps inside the phone, no sideways scroll, a 48px button`, async () => {
          const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
          // What the tap says depends on the internet; that of the machine that runs this has no say in it.
          await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => true }));
          const button = page.getByRole('button', { name: c.button });
          await openLayout(page, `layout/app-update-notice.html?case=${c.query}&font=${font}`, button);
          await settle(button);
          if (c.tap) await button.click();
          await page.getByText(c.words).waitFor();
          expect(await page.getByText(c.words).count(), 'the words show once').toBe(1);
          const pill = page.locator('.toast').first();
          const fits = await pill.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return { left: rect.left, right: rect.right, scroll: el.scrollWidth, client: el.clientWidth };
          });
          expect(fits.left).toBeGreaterThanOrEqual(0);
          expect(fits.right).toBeLessThanOrEqual(width);
          expect(fits.scroll).toBeLessThanOrEqual(fits.client + 1);
          const box = await button.boundingBox();
          // The button's words stand on one line, and never beside words squeezed into a narrow column (issue #1695).
          const lines = await button.evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
          });
          expect(lines, 'lines of the button').toBe(1);
          const words = await pill.locator('.toast-words').boundingBox();
          expect(words && words.width, 'width of the words').toBeGreaterThanOrEqual(175.5);
          if (words && box && c.under) expect(words.y + words.height, 'the button is under the words').toBeLessThanOrEqual(box.y + 12);
          expect(box && box.height >= 48 && box.x >= 0 && box.x + box.width <= width, JSON.stringify(box)).toBe(true);
          expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
          await page.close();
        });
      }
    });
  }
}

describe('a toast with Undo at 360px, text 1.5x (issue #1709)', () => {
  for (const which of ['undo', 'undo-busy']) {
    it(`${which === 'undo' ? 'idle' : 'while its request runs'}: the words keep their width, the button its one line, inside the phone`, async () => {
      const page = await browser.newPage({ viewport: { width: 360, height: 700 }, hasTouch: true, isMobile: true });
      const button = page.getByRole('button', { name: 'Undo' });
      await openLayout(page, `layout/app-update-notice.html?case=${which}&font=1.5`, button);
      await settle(button);
      expect(await button.getAttribute('aria-busy')).toBe(which === 'undo' ? null : 'true');
      const words = (await page.locator('.toast-words').boundingBox())!;
      const box = (await button.boundingBox())!;
      const sizes = JSON.stringify({ words, box });
      expect(words.width, sizes).toBeGreaterThanOrEqual(175.5);
      expect(box.height, sizes).toBeGreaterThanOrEqual(48);
      expect(box.x + box.width, sizes).toBeLessThanOrEqual(360);
      expect(box.y < words.y + words.height - 12 ? box.x >= words.x + words.width : true, `beside the words or under them: ${sizes}`).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(360);
      await page.close();
    });
  }
});
