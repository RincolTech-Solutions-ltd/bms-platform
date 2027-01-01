import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkEnds } from './amount-checks';
import { openLayout, settle } from './open';

// Agent banking (issue #1878) on a 360 wide phone, in normal and large text: Today during the day and one day with both counts stay
// inside the phone, every amount on one line and every button and link inside the page. The page is layout/agency.html.

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const WIDTH = 360;

describe.each([[1], [1.5]] as const)('agent banking at 360px, font scale %s', (font) => {
  for (const [name, ready] of [['today', 'Count the evening'], ['day', 'Put the evening count right']] as const) {
    it(`fits the phone on ${name}`, async () => {
      const page = await browser.newPage({ viewport: { width: WIDTH, height: 760 }, hasTouch: true, isMobile: true });
      await openLayout(page, `layout/agency.html?page=${name}&font=${font}`, page.getByRole('button', { name: ready }));
      await settle(page.locator('main'));
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/agency-${name}-${font}.png`, fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
      expect(await page.evaluate(checkEnds), 'amounts that do not end on one line').toEqual([]);
      const boxes = await page.locator('main button, main a').evaluateAll((all) => all.map((e) => {
        const r = e.getBoundingClientRect();
        return { text: e.textContent ?? '', left: r.left, right: r.right, height: r.height };
      }));
      expect(boxes.length).toBeGreaterThan(1);
      for (const b of boxes.filter((x) => x.height > 0)) {
        expect(b.left, `${b.text} inside the phone`).toBeGreaterThanOrEqual(0);
        expect(b.right, `${b.text} inside the phone`).toBeLessThanOrEqual(WIDTH);
      }
      await page.close();
    });
  }
});
