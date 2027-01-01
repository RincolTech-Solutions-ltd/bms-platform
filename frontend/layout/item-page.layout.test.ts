import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The item page on a phone 412 wide (issue #813), at the default and a large font size: long shop and item names, large
// quantities and amounts stay inside each card, nothing scrolls sideways, figures are tabular, a card has one border all round
// and no gradient, and the shop choice, the days and Show older movements are full 48px targets. A seller's page has no buying
// figure or profit.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 412;

async function open(font: number, extra = ''): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
  return openLayout(page, `layout/item-page.html?font=${font}${extra}`, page.locator('[data-testid="item-move"]').first());
}

const pageWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

async function cards(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-testid="item-here"] .key-figure, [data-testid="item-move"] > .stock-row')].map((card) => {
      const box = card.getBoundingClientRect();
      const style = getComputedStyle(card);
      return {
        right: box.right,
        left: box.left,
        over: [...card.querySelectorAll<HTMLElement>('*')].filter((e) => e.getBoundingClientRect().right > box.right + 0.5).map((e) => e.tagName),
        edges: new Set([style.borderLeftWidth, style.borderRightWidth, style.borderTopWidth, style.borderBottomWidth]).size,
        tabular: style.fontVariantNumeric.includes('tabular-nums'),
        gradient: style.backgroundImage !== 'none',
      };
    }),
  );
}

describe.each([1, 2])('The item page at 412px, font scale %i', (font) => {
  it('keeps every shop and movement card, its long names and large figures inside the phone', async () => {
    const page = await open(font);
    expect(await pageWidth(page), 'page width').toBeLessThanOrEqual(WIDTH);
    const all = await cards(page);
    expect(all).toHaveLength(4);
    for (const card of all) {
      expect(card.left, 'card inside the phone').toBeGreaterThanOrEqual(0);
      expect(card.right, 'card inside the phone').toBeLessThanOrEqual(WIDTH);
      expect(card.over, 'nothing past the card').toEqual([]);
      expect(card.edges, 'no side or top stripe: one border width all round').toBe(1);
      expect(card.tabular, 'tabular figures').toBe(true);
      expect(card.gradient, 'no gradient').toBe(false);
    }
    await page.close();
  });

  it('makes the shop choice, the days and Show older movements full 48px targets', async () => {
    const page = await open(font);
    const targets = [
      page.locator('#item-shop'),
      page.getByRole('button', { name: 'Show older movements' }),
      ...(await page.locator('.rh-days').all()),
    ];
    for (const target of targets) {
      const box = await target.boundingBox();
      expect(box?.height ?? 0, await target.evaluate((e) => e.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(48);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(WIDTH);
    }
    await page.close();
  });

  it('shows a seller the quantities and no buying figure or profit, with the same full size targets', async () => {
    const page = await open(font, '&seller=1');
    expect(await pageWidth(page), 'page width').toBeLessThanOrEqual(WIDTH);
    for (const target of [page.locator('#item-shop'), page.getByRole('button', { name: 'Show older movements' })]) {
      expect((await target.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
    }
    const text = (await page.locator('body').textContent()) ?? '';
    expect(text).toContain('In stock after');
    expect(text).not.toMatch(/buying price|profit/i);
    await page.close();
  });
});

// Issue #1472: the shop in use first, the others on a line each; and Change, whose four things and Save stand on one screen.
it.each([[360, 760], [412, 915]])('shows the shop in use large and the others on one line each, with Change in the bar at the foot, at %i by %i', async (width, height) => {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await openLayout(page, 'layout/item-page.html?', page.getByTestId('item-here'));
  // Drawn in the browser's own wider font, before Open Sans has loaded, a line at 360px takes one more.
  await settle(page.locator('#root'));
  const here = await page.locator('.key-figure-value').evaluate((q) => ({ text: q.textContent, size: Number.parseFloat(getComputedStyle(q).fontSize) }));
  expect(here.text).toBe('1234560 pieces');
  expect(here.size).toBeGreaterThanOrEqual(28);
  expect(await page.getByTestId('item-shop').allTextContents()).toEqual(['Test Back Store7.5 pieces', 'Test Old Kiosk (closed)-1 piece, below zero']);
  for (const line of await page.getByTestId('item-shop').all()) expect((await line.boundingBox())?.height ?? 99).toBeLessThanOrEqual(56);
  const total = await page.getByTestId('item-total').boundingBox();
  expect((total?.y ?? Infinity) + (total?.height ?? 0), 'the total is on the first screen').toBeLessThanOrEqual(height);
  expect(await pageWidth(page)).toBeLessThanOrEqual(width);
  // Issue #1512: the one main button is in the bar, on the first screen before any scroll.
  const change = await page.locator('.action-bar .rt-primary').boundingBox();
  expect(change?.height ?? 0).toBeGreaterThanOrEqual(47.5);
  expect((change?.y ?? Infinity) + (change?.height ?? 0)).toBeLessThanOrEqual(height);
  await page.close();
});

// Change is fixed at the foot of a phone, so the page scrolls under it: each target of the page must come clear of it, the last too.
it.each([[412, 915, 1], [320, 640, 2]])('brings every link and button of the page clear of the bar with Change at %i by %i, text %i times', async (width, height, font) => {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await openLayout(page, `layout/item-page.html?font=${font}`, page.getByTestId('item-here'));
  const met = await page.evaluate(() => {
    const bar = document.querySelector('.action-bar') as HTMLElement;
    const all = [...document.querySelectorAll<HTMLElement>('.app-shell :is(a[href], button, select)')].filter((el) => !bar.contains(el) && el.getBoundingClientRect().height > 0);
    const under = all.filter((el) => {
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      return r.bottom > b.top && r.top < b.bottom;
    });
    return { fixed: getComputedStyle(bar).position, targets: all.length, under: under.map((el) => el.textContent) };
  });
  expect(met.fixed).toBe('fixed');
  expect(met.targets).toBeGreaterThan(4);
  expect(met.under).toEqual([]);
  await page.close();
});

it.each([[320, 640, 2], [390, 844, 1], [1366, 768, 1], [1920, 1080, 1]])('keeps the figure, the shops and the movements inside the page at %i by %i, text %i times', async (width, height, font) => {
  const page = await browser.newPage({ viewport: { width, height }, ...(width < 720 ? { hasTouch: true, isMobile: true } : {}) });
  await openLayout(page, `layout/item-page.html?font=${font}`, page.getByTestId('item-here'));
  expect(await pageWidth(page)).toBeLessThanOrEqual(width);
  for (const card of await cards(page)) expect(card.over, 'nothing past the card').toEqual([]);
  await page.close();
});

it.each([[360, 760], [412, 915], [1280, 800]])('holds the five things and Save of Change without scrolling, amounts whole, at %i by %i', async (width, height) => {
  const page = await browser.newPage({ viewport: { width, height }, ...(width < 720 ? { hasTouch: true, isMobile: true } : {}) });
  await openLayout(page, 'layout/item-page.html?', page.getByTestId('item-here'));
  await page.getByRole('button', { name: /^Change: / }).click();
  const sheet = page.getByRole('dialog', { name: /^Change / });
  await sheet.getByText(/Last bought/).waitFor();
  await page.waitForTimeout(300);
  // On a phone nothing of the page behind shows beside the item being changed (issue #1476).
  if (width < 720) expect(await sheet.boundingBox()).toEqual({ x: 0, y: 0, width, height });
  const bodyBox = await sheet.locator('.sheet-body').boundingBox();
  const bottom = (bodyBox?.y ?? 0) + (bodyBox?.height ?? 0);
  const save = sheet.getByRole('button', { name: 'Save' });
  const held = [sheet.getByLabel(/^In stock at/), sheet.getByLabel('Name', { exact: true }), sheet.getByLabel(/^Selling price/), sheet.getByLabel(/^Buying price/), save];
  for (const target of held) {
    const box = await target.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(47.5);
    expect((box?.y ?? Infinity) + (box?.height ?? 0)).toBeLessThanOrEqual(Math.min(bottom, height) + 0.5);
    expect(box?.y ?? -1).toBeGreaterThanOrEqual(bodyBox?.y ?? 0);
  }
  // Save stays in sight by itself, so what stands over it is measured too: the buying price and what is said of it end above it (issue #1865: it has a box of its own).
  const cost = await sheet.getByTestId('change-cost').boundingBox();
  expect((cost?.y ?? Infinity) + (cost?.height ?? 0), 'the buying price is over Save').toBeLessThanOrEqual(((await save.boundingBox())?.y ?? 0) + 0.5);
  expect(await sheet.getByLabel(/^Selling price/).evaluate((i: HTMLInputElement) => ({ value: i.value, cut: i.scrollWidth > i.clientWidth }))).toEqual({ value: '999,999,999', cut: false });
  expect(await sheet.locator('.sheet-body').evaluate((b) => b.scrollWidth - b.clientWidth)).toBeLessThanOrEqual(0);
  // A new quantity offers a reason: its field and both ready ones are full targets inside the sheet, and Save is still in sight.
  await held[0]?.fill('6');
  for (const reason of await sheet.locator('.change-why input, .change-why button').all()) {
    const box = await reason.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(47.5);
    expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(width);
  }
  const still = await save.boundingBox();
  expect((still?.y ?? Infinity) + (still?.height ?? 0)).toBeLessThanOrEqual(Math.min(height, ((await sheet.boundingBox())?.y ?? 0) + ((await sheet.boundingBox())?.height ?? 0)) + 0.5);
  await page.close();
});
