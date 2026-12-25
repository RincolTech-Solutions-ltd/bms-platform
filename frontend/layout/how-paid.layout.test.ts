import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The one payment choice (issue #1507, ADR-231) in Chromium: every way whole, at least 48px, none over another, on the screen, from a
// 320px phone with large text to 1920px. The page is layout/how-paid.html: three, four and six ways, the widest a form has.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe.each([[320, 200], [360, 100], [390, 100], [720, 100], [1366, 100], [1920, 100]])('How is it paid? at %ipx with text at %i%', (width, text) => {
  it.each(['shop', 'lending', 'delivery'])('shows every way of the %s row whole', async (row) => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await openLayout(page, 'layout/how-paid.html', page.locator(`#${row}`));
    await page.evaluate((size) => { document.documentElement.style.fontSize = `${size}%`; }, text);
    await settle(page.locator(`#${row}`));
    const ways = await page.locator(`#${row} [role="radio"]`).evaluateAll((all) => all.map((el) => {
      const b = el.getBoundingClientRect();
      return { name: el.textContent, x: b.x, y: b.y, right: b.right, bottom: b.bottom, cut: el.scrollWidth > el.clientWidth + 1 };
    }));
    for (const [i, a] of ways.entries()) {
      expect(a.bottom - a.y, `${a.name} high`).toBeGreaterThanOrEqual(48);
      expect(a.x >= 0 && a.right <= width, `${a.name} on the screen`).toBe(true);
      expect(a.cut, `${a.name} cut`).toBe(false);
      for (const b of ways.slice(i + 1)) expect(a.right <= b.x + 0.5 || b.right <= a.x + 0.5 || a.bottom <= b.y + 0.5, `${a.name} over ${b.name}`).toBe(true);
    }
    // Three and four ways are one row on an ordinary phone and wider.
    if (text === 100 && row !== 'delivery') expect(new Set(ways.map((w) => Math.round(w.y))).size, 'one row').toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});
