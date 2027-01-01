import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';
import { checkScroll, measure, open, scrollTo } from './stock-list-checks';

// My stock on a phone (issue #1395, ADR-216): the list on the first screen under one row on top, and the measures the issue sets at
// 412 by 915 and 393 by 760: at least 7 whole items when it opens (6 at 393 by 760 with a notice over them, issue #1505), at least 9 after scrolling, at most 100px fixed then, headings
// included. 360 by 640 is measured too. The shop on screen is still named after a scroll, no gap opens and no line moves in the page,
// a person who asks for reduced motion sees nothing slide, and the keyboard never lands under a bar. With LAYOUT_SHOTS=1 it saves the
// pictures of the pull request in docs/ui/phone-list-1395.

let browser: Browser;
const SHOTS = process.env.LAYOUT_SHOTS === '1' ? resolve(process.cwd(), '../docs/ui/phone-list-1395') : null;

beforeAll(async () => {
  browser = await chromium.launch();
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

afterAll(async () => {
  await browser?.close();
});

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

/** Each switch over the list: its group, its row, where the words end and where the switch stands. */
const switchRows = (page: Page) => page.locator('.list-switches .set-row').evaluateAll((all) => all.map((row) => {
  const box = row.getBoundingClientRect(), control = row.querySelector('.switch')?.getBoundingClientRect(), words = row.querySelector('.set-words')?.getBoundingClientRect();
  return { group: [...document.querySelectorAll('.list-switches')].indexOf(row.closest('.list-switches') as Element), words: row.textContent ?? '', top: box.top, bottom: box.bottom, right: box.right, height: box.height, end: control?.right ?? 0, apart: (control?.left ?? 0) - (words?.right ?? 0), line: getComputedStyle(row).borderTopWidth };
}));

it('has the switches side by side on a laptop, each beside its words (issue #1810)', async () => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  await openLayout(page, 'layout/stock-list.html', page.locator('.list-switches .switch').first());
  await settle(page.locator('.list-switches').first());
  // Group by category stands over the list itself, apart from what the filters show.
  const rows = await switchRows(page);
  expect(rows.filter((r) => r.group === rows[0]?.group).length).toBeGreaterThanOrEqual(2);
  for (const r of rows) {
    expect(r.top, r.words).toBe(rows.find((x) => x.group === r.group)?.top);
    expect(r.apart, r.words).toBeLessThanOrEqual(16.5);
    expect(r.line, r.words).toBe('0px');
  }
  await page.close();
});

const SIZES = [
  { width: 412, height: 915, least: { open: 7, scrolled: 9 } },
  { width: 393, height: 760, least: { open: 7, scrolled: 9 } },
  { width: 360, height: 640, least: { open: 5, scrolled: 7 } },
];

describe.each(SIZES)('My stock at $width by $height', ({ width, height, least }) => {
  it.each([['all shops', ''], ['one shop with a long name', 'shop=one'], ['a seller', 'shop=one&role=sales'], ['counts waiting for the owner', 'waiting=1']])('shows the list first, and more of it after a scroll: %s', async (who, params) => {
    const page = await open(browser, { width, height }, params);
    await shot(page, `${who.replaceAll(' ', '-')}-${width}`);
    // A notice stands over the search in one 48px row, so it costs the first screen one item at most.
    await checkScroll(page, `My stock, ${who} at ${width} by ${height}`, params === 'waiting=1' && width < 412 ? { ...least, open: least.open - 1 } : least);
    await scrollTo(page, 3000);
    await shot(page, `${who.replaceAll(' ', '-')}-scrolled-${width}`);
    const m = await measure(page);
    expect(m.where.text).toBe(params.includes('shop=one') ? 'Another test shop with a rather long name on the main road (BR1)' : 'All shops');
    // Issue #1512: a row says its own prices, so there are no headings over the list.
    expect(m.headings).toEqual([]);
    await page.close();
  });

  it('gives every control of the header a 48px target, 8px from the next', async () => {
    const page = await open(browser, { width, height }, 'shop=one');
    const targets = await page.locator('.staff-bar-top button:visible, .staff-bar-top .top-title, .lh-search input, .lh-search button, .lh-chips button').evaluateAll((all) =>
      all.map((el) => ({ name: `${el.className} ${el.textContent ?? ''}`.trim(), box: el.getBoundingClientRect().toJSON() as DOMRect })).filter((t) => t.box.width > 0));
    expect(targets.length).toBeGreaterThanOrEqual(7);
    for (const t of targets) {
      expect(t.box.height, t.name).toBeGreaterThanOrEqual(47.5);
      expect(t.box.width, t.name).toBeGreaterThanOrEqual(47.5);
    }
    // The Filter button is the end of the search field, one control; every other pair stands apart.
    for (const [i, a] of targets.entries()) {
      for (const b of targets.slice(i + 1)) {
        if (a.box.top === b.box.top && /input|lh-filter/.test(b.name) && a.name === '') continue;
        const gap = Math.max(b.box.left - a.box.right, a.box.left - b.box.right, b.box.top - a.box.bottom, a.box.top - b.box.bottom);
        expect(gap, `${a.name} to ${b.name}`).toBeGreaterThanOrEqual(7.5);
      }
    }
    await page.close();
  });

  it('has the switches of the filters as rows, each switch at the end of its words (issue #1810)', async () => {
    const page = await open(browser, { width, height });
    await page.getByRole('button', { name: 'Filter' }).click();
    await settle(page.locator('.sheet-panel'));
    const rows = await switchRows(page);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const [i, r] of rows.entries()) {
      expect(r.height, r.words).toBeGreaterThanOrEqual(47.5);
      expect(r.right - r.end, `${r.words}: the switch ends the row`).toBeLessThanOrEqual(0.5);
      if (i > 0) expect(r.top, `${r.words} stands under the row before it`).toBeGreaterThanOrEqual((rows[i - 1]?.bottom ?? 0) - 0.5);
    }
    await page.close();
  });

  it('opens the filters over the lower part of the screen, with the list they change still in sight', async () => {
    const page = await open(browser, { width, height });
    await page.getByRole('button', { name: 'Filter' }).click();
    const sheet = page.getByRole('dialog', { name: 'Filter' });
    await sheet.waitFor();
    await settle(page.locator('.sheet-panel'));
    const top = (await page.locator('.sheet-panel').boundingBox())?.y ?? 0;
    expect(top, 'the sheet leaves the top of the list').toBeGreaterThanOrEqual(height * 0.38);
    const seen = await page.locator('.ps-line').evaluateAll((all, edge) => all.filter((l) => l.getBoundingClientRect().bottom <= edge).length, top);
    if (height >= 760) expect(seen, 'whole items over the sheet').toBeGreaterThanOrEqual(1);
    await sheet.getByRole('button', { name: /^Test Lighting/ }).click();
    await sheet.getByRole('button', { name: 'Show 13 items' }).waitFor();
    await sheet.getByRole('radio', { name: 'Low stock' }).click();
    await sheet.getByRole('button', { name: 'Show 9 items' }).waitFor();
    await shot(page, `filter-sheet-${width}`);
    expect(await sheet.locator('.sheet-body').evaluate((s) => s.scrollWidth - s.clientWidth), 'the sheet scrolls sideways').toBeLessThanOrEqual(0);
    await sheet.getByRole('button', { name: 'Show 9 items' }).click();
    await sheet.waitFor({ state: 'hidden' });
    expect(await page.locator('.ps-line').count()).toBe(9);
    await page.getByRole('button', { name: 'Filter, 2 on' }).waitFor();
    // Each filter comes off with a tap on its chip.
    await page.locator('.lh-chip', { hasText: 'Test Lighting' }).click();
    expect(await page.locator('.count-chip').allTextContents()).toEqual(['All 300', 'Low 20', 'Out 2']);
    await page.locator('.count-chip', { hasText: 'All' }).click();
    await page.getByRole('button', { name: 'Filter', exact: true }).waitFor();
    await page.close();
  });

  it('slides nothing for a person who asks for reduced motion, and still leaves the list its room', async () => {
    const page = await open(browser, { width, height }, 'shop=one', { reducedMotion: 'reduce' });
    const opened = await measure(page);
    expect(opened.items).toBeGreaterThanOrEqual(least.open);
    await scrollTo(page, 3000);
    const m = await measure(page);
    expect(m.items).toBeGreaterThanOrEqual(least.scrolled);
    expect(m.fixed).toBeLessThanOrEqual(100);
    expect(m.where.shown).toBe(true);
    const moved = await page.locator('.staff-bar, .lh-search, .lh-chips, .lh-heads').evaluateAll((all) => all.map((el) => getComputedStyle(el)).filter((s) => s.transform !== 'none').length);
    expect(moved, 'rows moved by a transform').toBe(0);
    // Up again: the bar is at the top of the page, where it left.
    await scrollTo(page, 2900);
    expect((await measure(page)).bar.bottom).toBeLessThanOrEqual(0);
    await scrollTo(page, 0);
    expect((await measure(page)).bar.top).toBeCloseTo(0, 0);
    await page.close();
  });

  it('never leaves the keyboard on something under the header or the tabs', async () => {
    const page = await open(browser, { width, height });
    const hidden = () => page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const r = el.getBoundingClientRect();
      if (el.closest('.staff-bar, .lh-search, .lh-chips')) return r.top < -0.5 ? `${el.className} is off the screen at ${r.top}` : '';
      const head = document.querySelector('.lh-heads')?.getBoundingClientRect().bottom ?? 0;
      const tabs = document.querySelector('.tab-bar')?.getBoundingClientRect().top ?? 0;
      return r.top < head - 1 || r.bottom > tabs + 1 ? `${el.textContent} at ${r.top} to ${r.bottom}, header to ${head}, tabs from ${tabs}` : '';
    });
    await page.locator('.ps-line').first().focus();
    for (let i = 0; i < 25; i++) await page.keyboard.press('Tab');
    await page.waitForTimeout(300);
    expect(await hidden()).toBe('');
    for (let i = 0; i < 14; i++) await page.keyboard.press('Shift+Tab');
    await page.waitForTimeout(300);
    expect(await hidden()).toBe('');
    // Back past the first line, into the chips that had slid away.
    for (let i = 0; i < 13; i++) await page.keyboard.press('Shift+Tab');
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.activeElement?.closest('.lh-chips, .lh-search, .staff-bar') !== null)).toBe(true);
    expect(await hidden()).toBe('');
    await page.close();
  });
});

it.each([[412, 915], [393, 760]])('opens the grouped list as high, and names the shop it was opened into: %i by %i', async (width, height) => {
  const page = await open(browser, { width, height }, 'view=grouped');
  await shot(page, `grouped-${width}`);
  const groups = await page.locator('.sw-line').evaluateAll((all) => all.filter((l) => l.getBoundingClientRect().bottom <= (document.querySelector('.tab-bar')?.getBoundingClientRect().top ?? 0)).length);
  console.log(`Grouped at ${width} by ${height}: ${groups} whole groups on the first screen`);
  expect(groups, 'whole groups on the first screen').toBeGreaterThanOrEqual(height > 800 ? 11 : 8);
  await page.locator('.sw-line', { hasText: 'Test category 2' }).click();
  await page.locator('.sw-line', { hasText: 'Test Shop One' }).click();
  await page.locator('.ps-line:not(.sw-line)').first().waitFor();
  await settle(page.locator('.lh-heads'));
  await shot(page, `grouped-items-${width}`);
  await scrollTo(page, 3000);
  const m = await measure(page);
  await shot(page, `grouped-items-scrolled-${width}`);
  // The picker says All branches; the figures are of one shop, and the header says which.
  expect(m.where).toMatchObject({ text: 'Test Shop One, Test category 2', shown: true });
  expect(m.headings).toEqual([]);
  expect(m.items).toBeGreaterThanOrEqual(9);
  expect(m.fixed).toBeLessThanOrEqual(100);
  await page.close();
});

it('says it is offline in the bar while it shows, and under the search after a scroll', async () => {
  const page = await open(browser, { width: 393, height: 760 }, 'offline=1');
  expect(await page.locator('.sync-button').getAttribute('aria-label')).toBe('Offline, 1 waiting to sync');
  await shot(page, 'offline-393');
  await scrollTo(page, 3000);
  const m = await measure(page);
  expect(m.where).toEqual({ text: 'All shops · Offline · 1 waiting to sync', shown: true, cut: false });
  expect(m.fixed).toBeLessThanOrEqual(100);
  await page.close();
});

it.each([[360, 1], [412, 1], [360, 2]])('says it over the groups too, on the line of the shop, within the 100px: %ipx, text %i times the size', async (width, font) => {
  const page = await open(browser, { width, height: 760 }, `view=grouped&offline=1&font=${font}`);
  await scrollTo(page, 3000);
  const m = await measure(page);
  expect(m.where).toMatchObject({ text: 'All shops · Offline · 1 waiting to sync', shown: true });
  expect(m.sideways, m.past).toBeLessThanOrEqual(0);
  if (font === 1) expect(m.fixed).toBeLessThanOrEqual(100);
  // At the top the bar says it, once.
  await scrollTo(page, 0);
  expect((await measure(page)).where.shown).toBe(false);
  expect(await page.locator('.sync-button').getAttribute('aria-label')).toBe('Offline, 1 waiting to sync');
  await page.close();
});

it('holds what the bar no longer shows in the account menu, inside the screen', async () => {
  const page = await open(browser, { width: 360, height: 640 });
  await page.getByRole('button', { name: /^Me, menu for/ }).click();
  const panel = page.locator('.top-menu-panel');
  await panel.waitFor();
  await shot(page, 'account-menu-360');
  const box = await panel.boundingBox();
  const tabs = (await measure(page)).tabs;
  expect((box?.y ?? 0) + (box?.height ?? Infinity)).toBeLessThanOrEqual(tabs);
  expect((box?.x ?? -1)).toBeGreaterThanOrEqual(0);
  for (const name of ['Refresh', 'Find a screen', 'Ask about My stock', 'Sales waiting on phones', 'Help', 'Sign out everywhere']) {
    const item = panel.getByRole('button', { name, exact: true }).or(panel.getByRole('link', { name, exact: true }));
    await item.scrollIntoViewIfNeeded();
    const b = await item.boundingBox();
    expect(b?.height ?? 0, name).toBeGreaterThanOrEqual(47.5);
  }
  await page.close();
});

it.each([360, 412])('fits large text at %ipx, each figure on a line of its own', async (width) => {
  const page = await open(browser, { width, height: 915 }, 'font=2&shop=one');
  await shot(page, `large-text-${width}`);
  expect((await measure(page)).sideways).toBeLessThanOrEqual(0);
  await scrollTo(page, 3000);
  const m = await measure(page);
  expect(m.where.shown).toBe(true);
  expect(m.gap).toBeLessThanOrEqual(1);
  await page.close();
});

// Issue #1512 (ADR-235): a colour stands on a row only where the item is low, finished or below zero, with its word; nothing is cut.
it.each([[320, 640, 2, 'light'], [320, 640, 1, 'dark'], [390, 844, 1, 'light'], [390, 844, 1, 'dark'], [390, 844, 2, 'light']])('says how many of each item at the right, whole, and colours only what is low or finished: %i by %i, text %i times, %s', async (width, height, font, theme) => {
  const page = await open(browser, { width, height }, `shop=one&font=${font}&theme=${theme}`);
  const m = await measure(page);
  expect(m.sideways, m.past).toBeLessThanOrEqual(0);
  expect((await page.locator('.count-chip').allTextContents()).slice(0, 3)).toEqual(['All 300', 'Low 20', 'Out 2']);
  const rows = await page.locator('.stock-row').evaluateAll((all) => all.slice(0, 7).map((r) => {
    const own = r.getBoundingClientRect();
    const end = r.querySelector('.list-row-end');
    const amount = r.querySelector<HTMLElement>('.list-row-amount');
    return {
      tag: r.querySelector('.badge')?.textContent ?? '',
      tone: r.querySelector('.badge')?.className ?? '',
      inside: (end?.getBoundingClientRect().right ?? Infinity) <= own.right && [...r.querySelectorAll('*:not(.visually-hidden)')].every((e) => e.closest('.visually-hidden') !== null || e.getBoundingClientRect().right <= own.right + 0.5),
      cut: (amount?.scrollWidth ?? 1) - (amount?.clientWidth ?? 0),
      tall: own.height,
    };
  }));
  expect(rows.map((r) => r.tag)).toEqual(['', '', 'Out of stock', 'Below zero', 'Low', 'Low', 'Low']);
  expect(rows.map((r) => r.tone.replace('badge badge-', ''))).toEqual(['', '', 'danger', 'danger', 'warning', 'warning', 'warning']);
  for (const r of rows) {
    expect(r.inside, r.tag).toBe(true);
    expect(r.cut, r.tag).toBeLessThanOrEqual(1);
    expect(r.tall).toBeGreaterThanOrEqual(47.5);
  }
  await page.close();
});

it.each([[1366, 768, 'light'], [1366, 768, 'dark'], [1920, 1080, 'light'], [1920, 1080, 'dark']])('has the same counts over the table of a laptop, a colour only on what is low or finished: %i by %i, %s', async (width, height, theme) => {
  const page = await browser.newPage({ viewport: { width, height } });
  await openLayout(page, `layout/stock-list.html?theme=${theme}&shop=one&count=30`, page.locator('main table'));
  expect(await page.locator('.count-chip').allTextContents()).toEqual(['All items 30', 'Low stock 20', 'Out of stock 2', 'Not selling']);
  expect(await page.locator('main table .badge-warning').count()).toBe(20);
  expect(await page.locator('main table .badge-danger').count()).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.close();
});

it('keeps the laptop as it was: the whole bar, the find bar and a table, in the dark theme too', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await openLayout(page, 'layout/stock-list.html?theme=dark&count=20', page.locator('.stock-matrix'));
  await shot(page, 'laptop-dark-1280');
  expect(await page.locator('.lh-search, .staff-bar-list, .ps-line').count()).toBe(0);
  for (const kept of ['.staff-bar .refresh-button', '.staff-bar .find-open', '.staff-bar .help-open', 'main h1', '.find-entries', '.find-bar .find-chips']) expect(await page.locator(kept).count(), kept).toBe(1);
  await page.close();
});
