import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// Ask your business laid out in Chromium (issue #1393): on phones 412 and 360 wide, at the default and a large font size, the box,
// an answer and the wait keep every word inside the card, everything that opens or asks something is a target of at least 48px, the
// page never scrolls sideways, and the box itself is on the first screen.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const CASES = [412, 360].flatMap((width) => [1, 1.5].map((font) => [width, font] as const));

describe.each(CASES)('Ask your business at %spx, font scale %s', (width, font) => {
  it('keeps every word and every target inside the card', async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/ask-business.html?font=${font}`, page.locator('[data-testid="ask-business"] .ask-answer').first());
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    const seen = await page.evaluate(() =>
      [...document.querySelectorAll('.card.ask')].map((card) => {
        const c = card.getBoundingClientRect();
        const of = (e: Element) => {
          const r = e.getBoundingClientRect();
          return { words: (e.textContent ?? '').slice(0, 60), left: r.left, right: r.right, height: r.height, over: e.scrollWidth - e.clientWidth };
        };
        return {
          card: { left: c.left, right: c.right },
          targets: [...card.querySelectorAll('a, button')].map(of),
          words: [...card.querySelectorAll('p:not(.visually-hidden), h3, li')].map(of),
          // An amount broken over two lines reads as a smaller one.
          amounts: [...card.querySelectorAll('.ask-figure strong')].map((e) => e.getClientRects().length),
          boxTop: card.querySelector('input')?.getBoundingClientRect().top ?? null,
        };
      }));
    expect(seen).toHaveLength(2);
    // Ask, two lines, two rows to call and one Call button, copy, the screen under the answer, the thing to do, two wrong buttons at most, two people and
    // two questions.
    expect(seen[0]?.targets.length).toBeGreaterThanOrEqual(12);
    expect(seen[0]?.targets.filter((t) => t.words === 'Call'), 'a button to call').toHaveLength(1);
    expect(seen[1]?.targets.map((t) => t.words)).toEqual(['Stop']);
    expect(seen[0]?.boxTop ?? 9999, 'the box on the first screen').toBeLessThan(300);
    expect(seen[0]?.amounts, 'the amount on one line').toEqual([1]);
    for (const { card, targets, words } of seen) {
      for (const t of targets) expect(t.height, t.words).toBeGreaterThanOrEqual(48);
      for (const t of [...targets, ...words]) {
        expect(t.over, t.words).toBeLessThanOrEqual(1);
        expect(t.left, t.words).toBeGreaterThanOrEqual(card.left);
        expect(t.right, t.words).toBeLessThanOrEqual(card.right + 0.5);
      }
    }
    if (process.env.ASK_SHOTS) await page.screenshot({ path: `${process.env.ASK_SHOTS}/ask-${width}-${font}.png`, fullPage: true });
    await page.close();
  });
});
