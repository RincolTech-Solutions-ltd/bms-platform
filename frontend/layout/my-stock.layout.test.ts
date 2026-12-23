import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// The lines of My stock on a phone 412 wide (issues #680 and #1395), at the default and a large font size: what a line opens, with
// Change and the shop label of the other pages full 48px targets, and no sideways scroll. The whole screen with its header is
// measured in stock-list.layout.test.ts. Switching shop from the label shows the dark toast inside the screen. With LAYOUT_SHOTS=1 it saves the pictures
// of the pull request in docs/ui/shop-owner-clarity-680.

let browser: Browser;
const SHOTS = process.env.LAYOUT_SHOTS === '1' ? resolve(process.cwd(), '../docs/ui/shop-owner-clarity-680') : null;

beforeAll(async () => {
  browser = await chromium.launch();
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 412;

async function open(font: number, theme = 'light'): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
  return openLayout(page, `layout/my-stock.html?font=${font}&theme=${theme}`, page.locator('.ps-line'));
}

describe.each([1, 2])('My stock at 412px, font scale %i', (font) => {
  it('opens a line onto its category, its item and Change, each a full target inside the phone', async () => {
    const page = await open(font);
    if (SHOTS && font === 1) await page.screenshot({ path: `${SHOTS}/01-my-stock-lines-412.png`, fullPage: true });
    expect(await page.locator('table, .rt-card').count()).toBe(0);
    await page.locator('.ps-line').first().click();
    const detail = page.locator('.ps-detail');
    expect(await detail.getByText('Extensions').isVisible()).toBe(true);
    for (const target of [detail.getByRole('link', { name: 'Open Test extension cable 4 way' }), detail.getByRole('button', { name: 'Change: Test extension cable 4 way' })]) {
      const box = await target.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(47.5);
      expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(WIDTH);
    }
    await detail.getByRole('button', { name: /^Change: / }).click();
    await page.getByRole('dialog', { name: /^Change / }).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    await page.close();
  });

  it('names the shop above the page content as a 48px target the switcher covers, and a switch shows the toast', async () => {
    const page = await open(font);
    const label = page.getByTestId('shop-here');
    expect(await label.textContent()).toContain('Test Branch A (BR1)');
    const boxes = await page.evaluate(() => {
      const shop = document.querySelector<HTMLElement>('.shop-here')?.getBoundingClientRect();
      const select = document.querySelector<HTMLElement>('.shop-here-select')?.getBoundingClientRect();
      const title = document.querySelector<HTMLElement>('main h1')?.getBoundingClientRect();
      return { shop: shop && { bottom: shop.bottom, height: shop.height, right: shop.right, width: shop.width }, select: select && { height: select.height, width: select.width }, titleTop: title?.top ?? 0 };
    });
    expect(boxes.shop?.height ?? 0).toBeGreaterThanOrEqual(48);
    expect(boxes.shop?.right ?? Infinity).toBeLessThanOrEqual(WIDTH);
    // The select covers the label inside its 1px edge, so a tap anywhere on it opens the picker.
    expect(boxes.select?.height ?? 0).toBeGreaterThanOrEqual((boxes.shop?.height ?? 0) - 2);
    expect(boxes.select?.width ?? 0).toBeGreaterThanOrEqual((boxes.shop?.width ?? 0) - 2);
    expect(boxes.shop?.bottom ?? Infinity).toBeLessThanOrEqual(boxes.titleTop);
    await page.getByRole('combobox', { name: 'Shop: Test Branch A (BR1). Switch shop' }).selectOption({ label: 'Test Branch B (BR2)' });
    const toast = page.getByRole('status').filter({ hasText: 'You are now in Test Branch B (BR2).' });
    await toast.waitFor();
    expect(await label.textContent()).toContain('Test Branch B (BR2)');
    const shape = await toast.evaluate((t) => {
      const box = t.getBoundingClientRect();
      const style = getComputedStyle(t);
      const probe = document.createElement('span');
      probe.style.color = 'var(--color-inverse)';
      document.body.append(probe);
      const inverse = getComputedStyle(probe).color;
      probe.remove();
      return { left: box.left, right: box.right, bottom: box.bottom, background: style.backgroundColor, inverse, edges: new Set([style.borderLeftColor, style.borderTopColor]).size };
    });
    expect(shape.background).toBe(shape.inverse);
    expect(shape.left).toBeGreaterThanOrEqual(0);
    expect(shape.right).toBeLessThanOrEqual(WIDTH);
    expect(shape.bottom).toBeLessThanOrEqual(915);
    if (SHOTS && font === 1) await page.screenshot({ path: `${SHOTS}/02-shop-switched-toast-412.png` });
    await page.close();
  });
});

it('shows one toast at a time: the switch replaces a toast of the screen', async () => {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
  await openLayout(page, 'layout/my-stock.html?screenToast=1', page.locator('.ps-line'));
  expect(await page.locator('.toast:visible').allTextContents()).toEqual(['Stock corrected.']);
  await page.getByRole('combobox', { name: /Switch shop/ }).selectOption({ label: 'Test Branch B (BR2)' });
  await page.locator('.shop-here-name', { hasText: 'Test Branch B (BR2)' }).waitFor();
  expect(await page.locator('.toast:visible').allTextContents()).toEqual(['You are now in Test Branch B (BR2).']);
  await page.close();
});

// JUSTIFICATION-A3: the 412px layout case issue #807 asks for; a new test, not a mechanism.
// Issue #807: every shop's quantity in each opened line, this shop first and larger, inside the phone at both font sizes, the
// quantities in tabular figures, no stripe and no Switch button.
describe.each([1, 2])('My stock with every shop at 412px, font scale %i', (font) => {
  it('says in the line what another shop holds, and lists each shop inside the opened line with no Switch button', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/my-stock.html?font=${font}&shops=1`, page.locator('.ps-line'));
    for (const line of await page.locator('.ps-line').all()) await line.click();
    await page.locator('.shop-qtys').first().waitFor();
    if (SHOTS && font === 1) await page.screenshot({ path: `${SHOTS}/05-my-stock-every-shop-412.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    expect(await page.getByRole('button', { name: /Switch to/ }).count()).toBe(0);
    const lists = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.shop-qtys')].map((list) => {
        const lines = [...list.querySelectorAll<HTMLElement>('li')];
        return {
          text: lines.map((l) => l.textContent ?? ''),
          inside: lines.every((l) => l.getBoundingClientRect().right <= window.innerWidth && l.getBoundingClientRect().left >= 0),
          tabular: [...list.querySelectorAll<HTMLElement>('.num')].every((n) => getComputedStyle(n).fontVariantNumeric.includes('tabular-nums')),
          hereLarger: lines[0] !== undefined && lines[1] !== undefined && parseFloat(getComputedStyle(lines[0]).fontSize) > parseFloat(getComputedStyle(lines[1]).fontSize),
        };
      }),
    );
    expect(lists).toHaveLength(3);
    for (const l of lists) {
      expect(l.text).toHaveLength(3);
      expect(l.text[0]).toMatch(/^In stock here: /);
      expect(l.inside, l.text.join(' / ')).toBe(true);
      expect(l.tabular, l.text.join(' / ')).toBe(true);
      expect(l.hereLarger, l.text.join(' / ')).toBe(true);
    }
    const lines = lists.flatMap((l) => l.text);
    expect(lines).toContain('Another shop with a rather long name on the main road: 0 pieces');
    expect(lines).toContain('Third Test Shop: -1 piece Below zero');
    await page.close();
  });
});

it('draws My stock and the shop label in the dark theme too', async () => {
  const page = await open(1, 'dark');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/04-my-stock-cards-dark-412.png`, fullPage: true });
  await page.close();
});
