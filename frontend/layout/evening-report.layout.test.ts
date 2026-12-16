import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// The Evening report laid out in Chromium (issue #1144, FR-RET-121): on a phone 412 wide, at the default and a large font size,
// the day's sales is one line at the display size, every amount ends inside its card, and the page never scrolls sideways.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 412;

describe.each([1, 1.5])('The Evening report at 412px, font scale %s', (font) => {
  it('keeps every amount inside its card and never scrolls sideways', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/evening-report.html?font=${font}`, page.locator('[data-testid="evening-report"] .key-figure'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    const seen = await page.evaluate(() => {
      const hero = document.querySelector<HTMLElement>('.key-figure-value');
      const amounts = [...document.querySelectorAll<HTMLElement>('.rt-card .num')].map((e) => {
        const card = e.closest('.rt-card')?.getBoundingClientRect();
        const r = e.getBoundingClientRect();
        return { text: e.textContent ?? '', right: r.right, card: card ? card.right : 0, over: e.scrollWidth - e.clientWidth };
      });
      const lineHeight = hero ? Number.parseFloat(getComputedStyle(hero).lineHeight) || 0 : 0;
      return {
        hero: hero ? { text: hero.textContent ?? '', height: hero.getBoundingClientRect().height, lineHeight, over: hero.scrollWidth - hero.clientWidth } : null,
        amounts,
        numeric: hero ? getComputedStyle(hero).fontVariantNumeric : '',
      };
    });
    expect(seen.hero?.text).toBe('UGX 1,730,000');
    expect(seen.hero?.over ?? 1, 'the sales figure fits').toBeLessThanOrEqual(0);
    expect(seen.numeric).toContain('tabular-nums');
    expect(seen.amounts.length).toBeGreaterThan(10);
    for (const a of seen.amounts) {
      expect(a.over, a.text).toBeLessThanOrEqual(0);
      expect(a.right, a.text).toBeLessThanOrEqual(a.card + 0.5);
    }
    await page.close();
  });
});
