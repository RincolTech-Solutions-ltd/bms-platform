import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Prices to check on a phone (issue #1145, ADR-171) at 360 and 412 wide, at the default and a large font size: the done screen's
// note keeps its line and its Check prices button inside the phone, the button 48px; each row of the list (a long name, a large
// new price) stays inside the phone with its whole row the tap target; the Update button is 48px or more and nothing scrolls
// sideways. The note is tinted with one border width all round, never a stripe.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(width: number, font: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true });
  await openLayout(page, `layout/prices-to-check.html?font=${font}`, page.getByRole('button', { name: 'Update 2 prices' }));
  await settle(page.getByRole('form', { name: 'Prices to check' }));
  return page;
}

describe.each([
  [360, 1],
  [412, 1],
  [412, 2],
])('Prices to check at %ipx, font scale %i', (width, font) => {
  it('keeps the note, the rows and the Update button inside the phone, every target 48px', async () => {
    const page = await open(width, font);

    const note = page.getByRole('note');
    const noteBox = await note.boundingBox();
    expect(noteBox && noteBox.x >= 0 && noteBox.x + noteBox.width <= width, 'note').toBe(true);
    const edges = await note.evaluate((el) => {
      const s = getComputedStyle(el);
      return new Set([s.borderLeftWidth, s.borderRightWidth, s.borderTopWidth, s.borderBottomWidth]).size;
    });
    expect(edges, 'no side or top stripe: one border width all round').toBe(1);
    const check = await page.getByRole('link', { name: 'Check prices' }).boundingBox();
    expect(check && check.x >= 0 && check.x + check.width <= width, 'Check prices').toBe(true);
    expect(check!.height, 'Check prices').toBeGreaterThanOrEqual(48);

    for (const name of [/Test extension cable/, /Test soap/]) {
      const row = page.getByRole('checkbox', { name }).locator('xpath=ancestor::label');
      const box = await row.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= width, `${name}`).toBe(true);
      expect(box!.height, `${name}`).toBeGreaterThanOrEqual(48);
      const over = await row.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return [...el.querySelectorAll<HTMLElement>('*')].filter((e) => e.getBoundingClientRect().right > r.right + 0.5).map((e) => e.tagName);
      });
      expect(over, `${name}: nothing past the row`).toEqual([]);
    }
    expect(await page.locator('.price-check-row .list-row-amount').first().evaluate((el) => getComputedStyle(el).fontVariantNumeric)).toContain('tabular-nums');

    const update = await page.getByRole('button', { name: 'Update 2 prices' }).boundingBox();
    expect(update && update.x >= 0 && update.x + update.width <= width, 'Update').toBe(true);
    expect(update!.height, 'Update').toBeGreaterThanOrEqual(48);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});
