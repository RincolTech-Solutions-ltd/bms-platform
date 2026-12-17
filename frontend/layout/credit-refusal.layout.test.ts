import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Sell's credit limit refusal on a phone (issue #1215): one column, the message, then the reason field under its label, then the
// hint, each the width of the box, at 412 and 360 wide and a large font. It used to lay them side by side in four narrow columns,
// a word or two a line.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe.each([
  [412, 1],
  [412, 1.25],
  [360, 1],
])('the credit limit refusal at %ipx, font scale %s', (WIDTH, font) => {
  it('stacks the message, the reason and the hint in one column inside the phone', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/credit-refusal.html?font=${font}`, page.getByTestId('limit-refusal'));
    const box = page.getByTestId('limit-refusal');
    await settle(box);
    const m = await box.evaluate((el) => {
      const outer = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const inner = outer.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
      const parts = [...el.children].map((c) => {
        const r = c.getBoundingClientRect();
        return { text: (c.textContent ?? '').trim().slice(0, 30), top: r.top, bottom: r.bottom, width: r.width, right: r.right };
      });
      return { right: outer.right, inner, parts, page: document.documentElement.scrollWidth };
    });
    expect(m.page, 'page width').toBeLessThanOrEqual(WIDTH);
    expect(m.right, 'box right edge').toBeLessThanOrEqual(WIDTH);
    expect(m.parts.length).toBeGreaterThanOrEqual(3);
    m.parts.forEach((p, i) => {
      expect(p.width, `${p.text} takes the width`).toBeGreaterThanOrEqual(m.inner - 1);
      if (i > 0) expect(p.top, `${p.text} is under the one before`).toBeGreaterThanOrEqual(m.parts[i - 1]!.bottom - 1);
    });
    expect(await page.getByLabel(/Why is this sale allowed/).isVisible()).toBe(true);
    await page.close();
  });
});
