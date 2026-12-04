import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The shared picker of a list of data on a phone 360 and 412 wide (issue #1008, ADR-138), at the default and a large font size:
// the field is a 48px button inside the page, the picker opens to the whole screen, lists the entries A to Z with the blank row
// first, draws only the rows in view, each row at least 48px and inside the screen, the Back button and the box are 48px, nothing
// scrolls sideways, and a long name wraps inside its row. From 720px the same screen is a card in the middle of the page.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe.each([360, 412])('the data picker at %ipx wide', (width) => {
  it.each([1, 2])('opens to the whole screen and fits at font scale %i', async (font) => {
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/data-picker.html?font=${font}`, page.getByRole('button', { name: /^Supplier/ }));
    await settle(page.locator('main'));
    const button = await page.getByRole('button', { name: /^Supplier/ }).boundingBox();
    expect(button?.height ?? 0, 'the field is a 48px target').toBeGreaterThanOrEqual(47.5);
    expect((button?.x ?? 0) + (button?.width ?? 0), 'the field ends inside the page').toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no sideways scroll before').toBeLessThanOrEqual(width);
    await page.getByRole('button', { name: /^Supplier/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Supplier' });
    await settle(dialog);
    const screenBox = await dialog.boundingBox();
    expect(screenBox?.width, 'the screen is the phone wide').toBe(width);
    expect(screenBox?.height, 'and the phone tall').toBe(800);
    const opts = page.getByRole('option');
    expect(await opts.first().textContent()).toBe('Every supplier');
    expect(await opts.nth(1).textContent()).toContain('Test Alpha Wholesale');
    expect(await opts.nth(2).textContent()).toContain('test beta traders');
    expect(await opts.count(), 'only the rows in view are drawn').toBeLessThan(60);
    const rows = await opts.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { h: r.height, right: r.right, left: r.left, over: e.scrollWidth > e.clientWidth + 1 }; }));
    for (const r of rows) {
      expect(r.h).toBeGreaterThanOrEqual(47.5);
      expect(r.left).toBeGreaterThanOrEqual(0);
      expect(r.right).toBeLessThanOrEqual(width + 0.5);
      expect(r.over, 'a row does not run out sideways').toBe(false);
    }
    const back = await page.getByRole('button', { name: 'Back' }).boundingBox();
    expect(back?.height ?? 0).toBeGreaterThanOrEqual(47.5);
    const box = await page.getByRole('combobox', { name: 'Supplier' }).boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(47.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no sideways scroll open').toBeLessThanOrEqual(width);
    // Typing filters at once, and the long name is found by two of its words in any order.
    await page.getByRole('combobox', { name: 'Supplier' }).fill('region eastern');
    await expect.poll(() => opts.count()).toBe(1);
    expect(await opts.first().textContent()).toContain('Gamma Hardware');
    await page.getByRole('option').first().click();
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    expect(await page.getByRole('button', { name: /^Supplier/ }).textContent()).toContain('Gamma Hardware');
    await page.close();
  });
});

describe('the data picker on a laptop', () => {
  it('is a card in the middle of the page, not the whole screen', async () => {
    const page = await browser.newPage({ viewport: { width: 1024, height: 800 } });
    await openLayout(page, 'layout/data-picker.html', page.getByRole('button', { name: /^Supplier/ }));
    await page.getByRole('button', { name: /^Supplier/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Supplier' });
    await settle(dialog);
    const b = await dialog.boundingBox();
    expect(b?.width ?? 0).toBeLessThanOrEqual(512);
    expect(b?.height ?? 0).toBeLessThan(800);
    expect(Math.abs((b?.x ?? 0) + (b?.width ?? 0) / 2 - 512), 'centred').toBeLessThan(2);
    // A click on the button that lies under the backdrop closes the picker and never reaches the button.
    const behind = await page.locator('#behind').boundingBox();
    expect(behind, 'the button behind is where the click goes').not.toBeNull();
    await page.mouse.click((behind?.x ?? 0) + (behind?.width ?? 0) / 2, (behind?.y ?? 0) + (behind?.height ?? 0) / 2);
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    expect(await page.locator('#behind').textContent()).toBe('Behind 0');
    await page.close();
  });
});
