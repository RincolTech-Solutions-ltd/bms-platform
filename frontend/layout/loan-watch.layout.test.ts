import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// Loans to watch on a phone, in Chromium (issue #1371): long findings with what to do next wrap inside the card, start at its left
// edge and never run off the screen.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe.each([
  [360, 1],
  [412, 1],
  [412, 1.5],
])('the findings at %ipx, font scale %s', (width, font) => {
  it('wraps its longest lines inside the card', async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });
    const list = page.getByRole('list', { name: /Findings, most money at risk first/ });
    await openLayout(page, `layout/loan-watch.html?font=${font}`, list);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    const lines = await list.getByRole('listitem').evaluateAll((all) =>
      all.map((e) => {
        // " at risk" after the amount is for screen readers only: clipped on the screen, but its text would be measured.
        e.querySelectorAll('.visually-hidden').forEach((hidden) => hidden.remove());
        const words = document.createRange();
        words.selectNodeContents(e);
        const text = words.getBoundingClientRect();
        const card = (e.closest('article') as HTMLElement).getBoundingClientRect();
        return { inside: text.left >= card.left && text.right <= card.right, height: text.height, align: getComputedStyle(e.firstElementChild as Element).textAlign };
      }),
    );
    expect(lines).toHaveLength(3);
    for (const l of lines) {
      expect(l.inside, 'words inside the card').toBe(true);
      expect(l.height, 'more than one row').toBeGreaterThan(60);
      expect(l.align).not.toBe('end');
    }
    await page.close();
  });
});
