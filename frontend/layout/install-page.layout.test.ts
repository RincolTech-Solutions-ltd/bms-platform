import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The install page (issue #1520) in Chromium on a phone 320 (text at 200%) and 390 wide, for every browser it speaks to: it covers the
// screen, never scrolls sideways, cuts nothing off, and its buttons are full width and at least 48px. The page is layout/install-page.html.

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const WAYS = ['prompt', 'safari&kept', 'ios-chrome', 'android-menu', 'open-safari', 'open-chrome&kept', 'prompt&done'];

describe.each([{ width: 320, font: 2 }, { width: 390, font: 1 }])('the install page at $width px, text $font x (#1520)', ({ width, font }) => {
  it.each(WAYS)('%s', async (way) => {
    const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
    if (way.includes('done')) await page.addInitScript(() => localStorage.setItem('bms.install.installedHere', '1'));
    const sheet = page.getByTestId('install-page');
    await openLayout(page, `layout/install-page.html?way=${way}&font=${font}`, sheet);
    await settle(sheet);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    const box = await sheet.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const wide = [...el.querySelectorAll('*')].filter((n) => !n.closest('svg') && (n.getBoundingClientRect().right > r.right + 0.5 || n.getBoundingClientRect().left < r.left - 0.5));
      return { x: r.x, y: r.y, w: r.width, h: r.height, scroll: el.scrollWidth, client: el.clientWidth, wide: wide.map((n) => n.outerHTML.slice(0, 80)) };
    });
    expect({ x: box.x, y: box.y, w: box.w, h: box.h }).toEqual({ x: 0, y: 0, w: width, h: 700 });
    expect(box.scroll).toBeLessThanOrEqual(box.client);
    expect(box.wide).toEqual([]);
    const buttons = await sheet.getByRole('button').evaluateAll((all) => all.map((b) => ({ w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height, cut: b.scrollWidth > b.clientWidth })));
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect(b.h >= 48 && b.w === width - 32 && !b.cut, JSON.stringify(b)).toBe(true);
    await page.close();
  });
});
