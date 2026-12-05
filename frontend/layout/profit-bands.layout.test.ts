import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The minimum profit bands editor on Retail settings (issue #1022) on a phone 360 and 412 wide: each row's two
// MoneyInputs and its Remove band button fit inside the screen and stay 48px, and the row does not scroll
// sideways. The page is layout/profit-bands.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe.each([360, 412])('The profit bands editor at %ipx (#1022)', (width) => {
  it('fits each row inside the screen with every control at least 48px', async () => {
    const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/profit-bands.html', page.getByRole('form', { name: 'Minimum profit bands' }));
    await settle(page.getByRole('form', { name: 'Minimum profit bands' }));

    for (const n of [1, 2]) {
      for (const label of [`Band ${n}: cost from`, `Band ${n}: minimum profit`]) {
        const box = await page.getByLabel(label).boundingBox();
        expect(box && box.x >= 0 && box.x + box.width <= width, label).toBe(true);
        expect(box!.height, label).toBeGreaterThanOrEqual(48);
      }
      const remove = await page.getByRole('button', { name: `Remove band ${n}` }).boundingBox();
      expect(remove && remove.x >= 0 && remove.x + remove.width <= width, `Remove band ${n}`).toBe(true);
      expect(remove!.height, `Remove band ${n}`).toBeGreaterThanOrEqual(48);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});
