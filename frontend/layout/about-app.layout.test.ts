import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The About row, the sign-in version note and the footer's copyright line of #1097 (ADR-161, docs/ui-rules.md rule 46) in Chromium
// on a phone 360 and 412 wide, at the default and a large text setting: every line fits inside the phone and wraps rather than
// scrolling sideways, the text is smaller than the page's body text, and it is the muted colour, not the body colour. The page
// is layout/about-app.html; the vite server it runs on has no build env, so the line says "(dev build)".

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const LINES = ['.about-app-version', '.version-note', '.app-footer-copyright'];

for (const width of [360, 412]) {
  for (const font of [1, 1.5]) {
    describe(`the About row and the footer at ${width}px, text ${font}x (#1097)`, () => {
      it('fit inside the phone, no sideways scroll, small and muted', async () => {
        const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
        const copyright = page.locator('.app-footer-copyright');
        await openLayout(page, `layout/about-app.html?font=${font}`, copyright);
        await settle(copyright);
        expect(await page.getByText('Version 0.1.0 (dev build)').count(), 'the row and the note').toBe(2);
        expect(await copyright.textContent()).toMatch(/^© \d{4} Rincol Tech Solutions Ltd\. All rights reserved\.$/);
        const body = await page.evaluate(() => {
          const s = getComputedStyle(document.body);
          return { size: parseFloat(s.fontSize), color: s.color };
        });
        for (const selector of LINES) {
          const line = page.locator(selector);
          const m = await line.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            return { left: r.left, right: r.right, scroll: el.scrollWidth, client: el.clientWidth, size: parseFloat(s.fontSize), color: s.color };
          });
          expect(m.left, selector).toBeGreaterThanOrEqual(0);
          expect(m.right, selector).toBeLessThanOrEqual(width);
          expect(m.scroll, selector).toBeLessThanOrEqual(m.client + 1);
          expect(m.size, `${selector} is smaller than body text`).toBeLessThan(body.size);
          expect(m.color, `${selector} is the muted colour`).not.toBe(body.color);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
        await page.close();
      });
    });
  }
}
