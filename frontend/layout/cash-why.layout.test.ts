import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// The cash-gap explainer (issue #1146, ADR-172) in Chromium on a phone 412 wide: the one small Why? beside a long shop name on a
// day card is a 48px target inside the card, and the why page shows what looks wrong in a tinted note, the short sentence and
// the likely causes, each a full-width 48px row with no sideways scroll and money in tabular figures. The page is
// layout/cash-why.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 412;

describe('the cash-gap explainer at 412px (#1146)', () => {
  it('the day card: one small Why? beside a long shop name, a 48px target inside the card', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/cash-why.html?card', page.getByText('Why?'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    expect(await page.getByText('Why?').count()).toBe(1);
    const why = await page.locator('.why-link').boundingBox();
    const card = await page.locator('.rt-card').boundingBox();
    expect(why && card && why.height >= 48 && why.width >= 48 && why.x >= card.x && why.x + why.width <= card.x + card.width).toBe(true);
    await page.close();
  });

  it('the why page: the note, the sentence and each cause fit, one tap each, in tabular figures', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/cash-why.html', page.getByText('Likely causes'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    const note = await page.locator('.alert-warning').boundingBox();
    expect(note && note.x >= 0 && note.x + note.width <= WIDTH).toBe(true);
    expect(await page.getByTestId('why-sentence').isVisible()).toBe(true);
    const fixes = await page.locator('.why-fix').all();
    expect(fixes.length).toBe(3);
    for (const fix of fixes) {
      const box = await fix.boundingBox();
      expect(box && box.height >= 48 && box.x >= 0 && box.x + box.width <= WIDTH).toBe(true);
    }
    const tabular = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.why-fix')].map((e) => getComputedStyle(e).fontVariantNumeric));
    expect(tabular.every((v) => v.includes('tabular-nums'))).toBe(true);
    const text = (await page.locator('main').last().textContent()) ?? '';
    expect(text).toContain('Change the expense');
    expect(text).toContain('Open the purchase');
    expect(text).toContain('Add banking');
    await page.close();
  });
});
