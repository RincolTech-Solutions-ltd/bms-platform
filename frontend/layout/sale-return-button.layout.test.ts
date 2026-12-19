import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Return goods (issue #1287) in a real browser on a phone 412 wide, and 360: on the sale it is a full button, at least 44px high,
// inside the phone; on each sale card it sits beside or under Open without overlapping it; the page never scrolls sideways.
// The page is layout/sale-return-button.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe.each([412, 360])('Return goods on a phone %ipx wide (#1287)', (width) => {
  it('is a real button inside the phone, never over Open', async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });
    const buttons = page.locator('[data-testid="return-goods"]');
    await openLayout(page, 'layout/sale-return-button.html', buttons.first());
    await settle(buttons.first());
    expect(await buttons.count(), 'the sale and its two cards').toBe(3);
    const main = await buttons.first().boundingBox();
    expect(main?.height ?? 0, 'a full size button').toBeGreaterThanOrEqual(44);
    for (let i = 0; i < 3; i++) {
      const box = await buttons.nth(i).boundingBox();
      expect(box, `button ${i}`).not.toBeNull();
      expect(box!.x, `button ${i} left`).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width, `button ${i} right`).toBeLessThanOrEqual(width);
    }
    const cards = page.locator('li.rt-card');
    for (let i = 0; i < 2; i++) {
      const open = await cards.nth(i).getByRole('button', { name: /^Open the sale/ }).boundingBox();
      const back = await cards.nth(i).locator('[data-testid="return-goods"]').boundingBox();
      const apart = back!.x >= open!.x + open!.width || back!.y >= open!.y + open!.height || open!.x >= back!.x + back!.width;
      expect(apart, `card ${i}: Return goods does not cover Open`).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no sideways scroll').toBeLessThanOrEqual(width);
    await page.close();
  });
});
