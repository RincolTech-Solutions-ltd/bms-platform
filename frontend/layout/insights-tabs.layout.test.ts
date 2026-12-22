import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The tabs of Insights on a phone, in Chromium (issue #1364): each is a 48px target 8px from the next, no tab is squeezed under its
// own words (they ran over each other at 412px), the row scrolls inside the page and the last tab can be reached and chosen.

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
])('the Insights tabs at %ipx, font scale %s', (width, font) => {
  it('stand 48px tall and 8px apart with their words inside them, and all can be reached', async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/insights-tabs.html?font=${font}`, page.getByRole('tablist'));
    await settle(page.getByRole('tablist'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    const tabs = await page.getByRole('tab').evaluateAll((all) =>
      all.map((e) => {
        const box = e.getBoundingClientRect();
        const words = document.createRange();
        words.selectNodeContents(e);
        const text = words.getBoundingClientRect();
        return { name: e.textContent ?? '', left: box.left, right: box.right, width: box.width, height: box.height, textLeft: text.left, textRight: text.right };
      }),
    );
    expect(tabs).toHaveLength(7);
    for (const [i, t] of tabs.entries()) {
      expect(t.height, `${t.name} height`).toBeGreaterThanOrEqual(48);
      expect(t.width, `${t.name} width`).toBeGreaterThanOrEqual(48);
      expect(t.textLeft, `${t.name} words start inside`).toBeGreaterThanOrEqual(t.left);
      expect(t.textRight, `${t.name} words end inside`).toBeLessThanOrEqual(t.right);
      const next = tabs[i + 1];
      if (next) expect(next.left - t.right, `${t.name} to ${next.name}`).toBeGreaterThanOrEqual(8);
    }
    await page.getByRole('tab', { name: 'Daily digest' }).tap();
    expect(await page.getByRole('tab', { name: 'Daily digest' }).getAttribute('aria-selected')).toBe('true');
    await page.close();
  });
});
