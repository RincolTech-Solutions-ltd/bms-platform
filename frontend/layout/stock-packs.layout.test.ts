import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// Stock in cartons and pieces laid out in Chromium (issue #650): Stock (one shop and All branches), Count stock and Move stock on a phone 360 wide, at the
// default and a large font size. The page never scrolls sideways, the quantity in packs and pieces wraps inside its cell, and on
// a count or a move line the two boxes, their labels, the 0 button and the total end inside the card, every box a full tap.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 360;

describe.each([1, 2])('Stock in cartons and pieces at 360px, font scale %i', (font) => {
  // Since issue #1395 an item on a phone is one line, its packs beside or under the name and its pieces under In stock.
  it.each(['stock', 'all'])('%s fits the phone, the packs, the pieces and each shop inside their line', async (screen) => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/stock-packs.html?screen=${screen}&font=${font}`, page.getByText('46 half cartons and 23 pieces'));
    for (const line of await page.locator('.ps-line').all()) await line.click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    const parts = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.ps-list > li')].flatMap((item) => {
        const box = item.getBoundingClientRect();
        return [...item.querySelectorAll<HTMLElement>('.ps-note, .ps-figure > :not(.ps-figure-name), .ps-shops li')].map((e) => ({
          what: `${e.className} ${e.textContent ?? ''}`, left: e.getBoundingClientRect().left, right: e.getBoundingClientRect().right, item: { left: box.left, right: box.right },
        }));
      }),
    );
    expect(parts.some((p) => p.what.includes('1,127 pieces') || p.what.includes('1127 pieces'))).toBe(true);
    if (screen === 'all') expect(parts.some((p) => p.what.includes('Test Store Kampala Road'))).toBe(true);
    for (const p of parts) {
      expect(p.right, p.what).toBeLessThanOrEqual(p.item.right + 0.5);
      expect(p.left, p.what).toBeGreaterThanOrEqual(p.item.left - 0.5);
    }
    await page.close();
  });

  it.each(['count', 'move'])('%s fits the phone with both boxes inside the card', async (screen) => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, hasTouch: true, isMobile: true });
    const id = screen === 'count' ? 'count-p1' : 'tq-0';
    await openLayout(page, `layout/stock-packs.html?screen=${screen}&font=${font}`, page.locator(`#${id}-packs`));
    if (screen === 'count') {
      await page.locator(`#${id}-packs`).fill('46');
      await page.locator(`#${id}`).fill('23');
    }
    await page.getByText('(1127 pieces)').waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    const parts = await page.evaluate((line) => {
      const card = document.getElementById(line)?.closest('.line-card');
      const box = card?.getBoundingClientRect();
      return {
        card: box ? { left: box.left, right: box.right } : null,
        parts: [...(card?.querySelectorAll<HTMLElement>('.count-part, .count-part > *, .count-entry button, .count-total') ?? [])].map((e) => {
          const r = e.getBoundingClientRect();
          return { what: `${e.tagName.toLowerCase()}.${e.className} ${e.id}`.trim(), left: r.left, right: r.right, height: r.height, over: e.scrollWidth - e.clientWidth, tag: e.tagName };
        }),
      };
    }, id);
    expect(parts.card).not.toBeNull();
    expect(parts.card?.right ?? Infinity).toBeLessThanOrEqual(WIDTH);
    expect(parts.parts.filter((p) => p.tag === 'INPUT')).toHaveLength(2);
    for (const p of parts.parts) {
      expect(p.right, p.what).toBeLessThanOrEqual((parts.card?.right ?? 0) + 0.5);
      expect(p.left, p.what).toBeGreaterThanOrEqual((parts.card?.left ?? 0) - 0.5);
      expect(p.over, p.what).toBeLessThanOrEqual(0);
      if (p.tag === 'INPUT' || p.tag === 'BUTTON') expect(p.height, p.what).toBeGreaterThanOrEqual(48);
    }
    await page.close();
  });
});
