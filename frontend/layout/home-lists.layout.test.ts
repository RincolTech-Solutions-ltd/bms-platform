import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Home's lists of a name and an amount, in Chromium (review of #1491): at the normal text size the amount stands on the name's own
// line, at the end of it, in every row of the shop's cards and of the fees to hand back. The rule that sends an amount under its
// words is for Loans to watch alone.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

it.each([
  ['Each shop today', 3, 360],
  ['Each shop today', 3, 390],
  ['Each shop today', 3, 1280],
  ['Top items', 2, 360],
  ['Renewal fees to hand back', 2, 360],
  ['Renewal fees to hand back', 2, 390],
  ['Renewal fees to hand back', 2, 1280],
])('%s keeps the amount of each of its %i rows on the line of its name, at %ipx', async (title, count, width) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, ...(width < 600 && { hasTouch: true, isMobile: true }) });
  const card = page.getByRole('article', { name: title });
  await openLayout(page, 'layout/home-lists.html', card.locator('.home-list'));
  await settle(card);
  const rows = await card.locator('.home-list > li').evaluateAll((all) =>
    all.map((row) => {
      const [words, amount] = [row.firstElementChild, row.lastElementChild].map((e) => (e as Element).getBoundingClientRect()) as [DOMRect, DOMRect];
      return { below: amount.top - words.top, apart: amount.left - words.right, end: row.getBoundingClientRect().right - amount.right };
    }),
  );
  expect(rows).toHaveLength(count);
  for (const r of rows) {
    expect(Math.abs(r.below), 'on the same line').toBeLessThanOrEqual(1);
    expect(r.apart, 'clear of the name').toBeGreaterThanOrEqual(8);
    expect(Math.abs(r.end), 'at the end of the line').toBeLessThanOrEqual(1);
  }
  await page.close();
});
