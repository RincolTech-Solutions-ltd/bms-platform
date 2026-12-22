import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// A lender's morning brief laid out in Chromium (issue #1377): on a phone 412 wide, at the default and a large font size, the
// thing to do is a full-width target of at least 48px whose words stay inside it, and the page never scrolls sideways.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 412;

describe.each([1, 1.5])('The morning brief at 412px, font scale %s', (font) => {
  it('keeps every word and every target inside the card', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/morning-brief.html?font=${font}`, page.locator('[data-testid="morning-brief"]'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    const seen = await page.evaluate(() => {
      const card = document.querySelector('.brief')!.getBoundingClientRect();
      return {
        card: { left: card.left, right: card.right },
        targets: [...document.querySelectorAll<HTMLElement>('.brief .link-row')].map((e) => {
          const r = e.getBoundingClientRect();
          return { left: r.left, right: r.right, height: r.height, over: e.scrollWidth - e.clientWidth };
        }),
      };
    });
    expect(seen.targets).toHaveLength(2);
    for (const t of seen.targets) {
      expect(t.height).toBeGreaterThanOrEqual(48);
      expect(t.over).toBeLessThanOrEqual(0);
      expect(t.left).toBeGreaterThanOrEqual(seen.card.left);
      expect(t.right).toBeLessThanOrEqual(seen.card.right + 0.5);
    }
    await page.close();
  });
});
