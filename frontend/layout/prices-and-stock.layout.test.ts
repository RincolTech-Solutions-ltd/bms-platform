import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Prices and stock on a phone 412 and 360 wide (issue #1384, FR-RET-142): at least 6 whole items between the search and the bottom
// tabs of the first screen, the figures of every line under their headings, the headings still there after a long scroll, whole
// numbers in tabular figures, 48px targets and no sideways scroll, for the owner and for a seller, who has no buying price and no
// empty column. With LAYOUT_SHOTS=1 it saves the pictures of the pull request in docs/ui/prices-and-stock-1384.

let browser: Browser;
const SHOTS = process.env.LAYOUT_SHOTS === '1' ? resolve(process.cwd(), '../docs/ui/prices-and-stock-1384') : null;
const HEIGHT = 915;

beforeAll(async () => {
  browser = await chromium.launch();
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

afterAll(async () => {
  await browser?.close();
});

async function open(width: number, params = ''): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: HEIGHT }, hasTouch: true, isMobile: true });
  await openLayout(page, `layout/prices-and-stock.html?${params}`, page.locator('.ps-line'));
  await settle(page.locator('.ps-headings'));
  return page;
}

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

/** The lines wholly between the sticky headings and the bottom tabs, and how each figure sits under its heading. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector('.find-bar')?.getBoundingClientRect();
    const tabs = document.querySelector('.tab-bar')?.getBoundingClientRect() ?? { top: 0 };
    const heads = [...document.querySelectorAll('.ps-headings > span')].map((h) => h.getBoundingClientRect().right);
    const lines = [...document.querySelectorAll<HTMLElement>('.ps-line')].filter((l) => {
      const r = l.getBoundingClientRect();
      return r.top >= (bar?.bottom ?? 0) - 1 && r.bottom <= tabs.top + 1;
    });
    return {
      page: document.documentElement.scrollWidth,
      barTop: bar?.top ?? 0,
      barBottom: bar?.bottom ?? 0,
      tabsTop: tabs.top,
      headsBottom: document.querySelector('.ps-headings')?.getBoundingClientRect().bottom ?? 0,
      heads,
      lines: lines.map((l) => ({
        text: l.textContent ?? '',
        height: l.getBoundingClientRect().height,
        rights: [...l.querySelectorAll('.ps-figure')].map((f) => f.getBoundingClientRect().right),
        cut: [...l.querySelectorAll<HTMLElement>('.ps-figure')].some((f) => [...f.children].some((c) => !c.classList.contains('ps-figure-name') && c.getBoundingClientRect().left < f.getBoundingClientRect().left - 0.5)),
        tall: [...l.querySelectorAll('.ps-figure')].some((f) => f.getBoundingClientRect().height > 26),
        tabular: [...l.querySelectorAll('.ps-figure')].every((f) => getComputedStyle(f).fontVariantNumeric.includes('tabular-nums')),
      })),
    };
  });

describe.each([412, 360])('Prices and stock at %ipx', (width) => {
  it.each([
    ['owner', '', 3], ['seller', 'role=sales', 2], ['owner-price-lists', 'lists=1', 3], ['owner-all-shops', 'all=1', 3], ['owner-all-shops-price-lists', 'all=1&lists=1', 3],
  ])('shows the %s at least 6 items on the first screen, every figure under its heading', async (who, params, columns) => {
    const page = await open(width, params);
    await shot(page, `${who}-${width}`);
    const m = await measure(page);
    console.log(`Prices and stock, ${who} at ${width}px: ${m.lines.length} whole items, ${Math.round(m.barBottom)} to ${Math.round(m.tabsTop)}\n  ${m.lines.map((l) => `${Math.round(l.height)}px ${l.text}`).join('\n  ')}`);
    expect(m.page, 'page width').toBeLessThanOrEqual(width);
    expect(m.lines.length, `whole items from ${m.barBottom} to ${m.tabsTop}: ${m.lines.map((l) => l.height).join(' ')}`).toBeGreaterThanOrEqual(6);
    expect(m.heads).toHaveLength(columns);
    for (const l of m.lines) {
      expect(l.height, l.text).toBeGreaterThanOrEqual(48);
      expect(l.rights, l.text).toHaveLength(columns);
      l.rights.forEach((r, i) => expect(Math.abs(r - (m.heads[i] ?? 0)), l.text).toBeLessThanOrEqual(1));
      expect(l.cut || l.tall, `a figure is cut or wraps: ${l.text}`).toBe(false);
      expect(l.tabular, l.text).toBe(true);
    }
    if (who === 'seller') expect(await page.locator('main').textContent()).not.toContain('Buying price');
    await page.close();
  });

  it('keeps the search and the headings in view while 1,000 items scroll, and finds one as it is typed', async () => {
    const page = await open(width, 'count=1000');
    await page.evaluate(() => window.scrollTo(0, 20_000));
    await settle(page.locator('.ps-headings'));
    const m = await measure(page);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(10_000);
    expect(m.barTop).toBeGreaterThanOrEqual(0);
    expect(m.headsBottom).toBeLessThan(HEIGHT / 2);
    expect(m.lines.length).toBeGreaterThanOrEqual(6);
    await page.getByRole('searchbox').fill('item 997');
    await page.waitForFunction(() => document.querySelectorAll('.ps-line').length === 1);
    expect(await page.locator('.ps-line').textContent()).toContain('Test item 997');
    await page.close();
  });

  it('opens the quantity of each shop with every shop chosen', async () => {
    const page = await open(width, 'all=1');
    await page.locator('.ps-line').first().click();
    expect(await page.locator('.ps-shops li').allTextContents()).toEqual(['Test Shop One (TS1)4 pieces', 'Another shop with a rather long name on the main road (TS2)0 pieces']);
    await shot(page, `all-shops-${width}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect((await page.locator('.ps-shops a').boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
    await page.close();
  });

  it('gives each figure its own named line at twice the text size, with no sideways scroll', async () => {
    const page = await open(width, 'font=2');
    await shot(page, `large-text-${width}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const names = await page.locator('.ps-line').first().locator('.ps-figure-name').evaluateAll((all) => all.map((n) => n.getBoundingClientRect().width));
    expect(names).toHaveLength(3);
    for (const w of names) expect(w).toBeGreaterThan(40);
    await page.close();
  });
});

it('is a table on a laptop, and draws in the dark theme', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await openLayout(page, 'layout/prices-and-stock.html?theme=dark', page.locator('.ps-table'));
  await shot(page, 'laptop-dark-1280');
  expect(await page.locator('.ps-table th').count()).toBe(4);
  expect(await page.locator('.ps-line').count()).toBe(0);
  await page.close();
});
