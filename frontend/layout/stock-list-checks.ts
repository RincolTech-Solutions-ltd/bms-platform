import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { expect } from 'vitest';
import { openLayout, settle } from './open';

// The measures of issue #1395 on My stock (layout/stock-list.html), shared by the Chromium and the WebKit test: how many whole items
// stand between the header and the bottom tabs, what stays fixed after a scroll, and that nothing in the page moves but by scroll.

/** A line of any list under the header: an item's, or a row of the kit. */
export const LINES = 'main .ps-line, main .row-list > li > .list-row';

export async function open(browser: Browser, size: { width: number; height: number }, params = '', more: BrowserContextOptions = {}, at = 'stock-list'): Promise<Page> {
  const page = await browser.newPage({ hasTouch: true, isMobile: true, ...more, viewport: size });
  await openLayout(page, `layout/${at}.html?${params}`, page.locator(LINES));
  await settle(page.locator('.lh-heads'));
  return page;
}

/** Scrolls to `y` as a thumb does, in steps, and waits for the header to come to rest. */
export async function scrollTo(page: Page, y: number, step = 60): Promise<void> {
  await page.evaluate(async ([to, by]) => {
    const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
    while (Math.abs(window.scrollY - (to as number)) > 0.5) {
      const was = window.scrollY;
      const left = (to as number) - was;
      window.scrollTo(0, was + Math.sign(left) * Math.min(Math.abs(left), by as number));
      await frame();
      if (window.scrollY === was) break;
    }
    await frame();
    await frame();
  }, [y, step]);
  await settle(page.locator('.lh-heads'));
}

/** To the last line. A line not drawn yet has a height only guessed (content-visibility), so the page grows on the way: again until it stays. */
export async function scrollToEnd(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
    for (let still = 0, tries = 0; still < 5 && tries < 200; tries++) {
      const end = document.documentElement.scrollHeight;
      window.scrollTo(0, end);
      await frame();
      await frame();
      still = document.documentElement.scrollHeight === end && window.scrollY + window.innerHeight >= end - 1 ? still + 1 : 0;
    }
  });
  await settle(page.locator('.lh-heads'));
}

export interface Measured {
  /** Whole items on show, and the height of each. */
  items: number;
  heights: number[];
  /** The bottom of the header, which is all that stays fixed at the top. */
  fixed: number;
  bar: { top: number; bottom: number };
  chips: { bottom: number };
  search: { top: number; bottom: number };
  /** The page between the header's bottom and the first line, when that is on screen: above 0 is an empty gap. */
  gap: number;
  tabs: number;
  /** How far the page is wider than the phone, and what stands past its right edge. */
  sideways: number;
  past: string;
  where: { text: string; shown: boolean; cut: boolean };
  headings: string[];
}

export const measure = (page: Page): Promise<Measured> =>
  page.evaluate(([width, rows]) => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
    const fixed = Math.max(...['.staff-bar', '.lh-search', '.lh-chips', '.lh-heads'].map((s) => box(s).bottom));
    // What stands over the list at the foot: the tabs, and the bar of a main action over them.
    const foot = document.querySelector('main .action-bar')?.getBoundingClientRect();
    const tabs = Math.min(box('.tab-bar').top, foot && foot.height > 0 ? foot.top : Infinity);
    const lines = [...document.querySelectorAll(rows)].map((l) => l.getBoundingClientRect()).filter((r) => r.height > 0 && r.top >= fixed - 1 && r.bottom <= tabs + 1);
    const where = document.querySelector<HTMLElement>('.lh-where');
    return {
      items: lines.length,
      heights: lines.map((r) => Math.round(r.height)),
      fixed,
      bar: { top: box('.staff-bar').top, bottom: box('.staff-bar').bottom },
      chips: { bottom: box('.lh-chips').bottom },
      search: { top: box('.lh-search').top, bottom: box('.lh-search').bottom },
      gap: box('main :is(.ps-list, .row-list)').top - box('.lh-heads').bottom,
      tabs,
      sideways: document.documentElement.scrollWidth - width,
      past: `page ${document.documentElement.scrollWidth}, root ${document.documentElement.clientWidth}, window ${window.innerWidth}: ${[...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > width + 0.5 && !e.closest('.lh-chip-row')).slice(0, 8).map((e) => `${e.tagName}.${e.getAttribute('class') ?? ''}`).join(' ')}; text wider than its box: ${[...document.querySelectorAll<HTMLElement>('body *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 1 && getComputedStyle(e).overflowX === 'visible').slice(0, 8).map((e) => `${e.tagName}.${e.getAttribute('class') ?? ''} ${e.scrollWidth}`).join(' ')}`,
      where: { text: where?.textContent ?? '', shown: where !== null && getComputedStyle(where).opacity === '1', cut: where !== null && where.scrollWidth > where.clientWidth },
      headings: [...document.querySelectorAll('.lh-heads .ps-headings > span')].map((h) => h.textContent ?? ''),
    };
  }, [page.viewportSize()?.width ?? 0, LINES] as const);

/** Down a long way and up a little: the small header, then the whole one, with nothing laid out again on the way. */
export async function checkScroll(page: Page, name: string, least: { open: number; scrolled: number }): Promise<void> {
  const first = await measure(page);
  expect(first.sideways, `sideways scroll: ${first.past}`).toBeLessThanOrEqual(0);
  expect(first.where.shown, 'the shop is said twice').toBe(false);
  expect(first.items, `whole items on the first screen: ${first.heights.join(' ')}`).toBeGreaterThanOrEqual(least.open);
  // Where the lines of the first screen stand in the page, which a scroll must never change. A line not drawn yet has a height only
  // guessed (content-visibility), so those further down are left out.
  const places = () => page.locator(LINES).evaluateAll((all, seen) => all.slice(0, seen).map((l) => Math.round(l.getBoundingClientRect().top + window.scrollY)), first.items);
  const before = await places();

  // No gap opens over the list at any point of the first scroll.
  for (let y = 0; y <= 260; y += 20) {
    await scrollTo(page, y);
    expect((await measure(page)).gap, `a gap over the list at ${y}px`).toBeLessThanOrEqual(1);
  }
  await scrollTo(page, 3000);
  const small = await measure(page);
  console.log(`${name}: ${first.items} whole items open under ${Math.round(first.fixed)}px, ${small.items} scrolled under ${Math.round(small.fixed)}px, bottom tabs at ${Math.round(first.tabs)}px`);
  expect(small.items, `whole items after scrolling: ${small.heights.join(' ')}`).toBeGreaterThanOrEqual(least.scrolled);
  expect(small.fixed, 'what stays fixed').toBeLessThanOrEqual(100);
  expect(small.bar.bottom, 'the top bar is away').toBeLessThanOrEqual(0.5);
  expect(small.chips.bottom, 'the chips are behind the search').toBeLessThanOrEqual(small.search.bottom + 0.5);
  expect(small.search.top).toBeGreaterThanOrEqual(-0.5);
  expect(small.where.shown, 'the shop is still named').toBe(true);

  await scrollTo(page, 2900);
  const back = await measure(page);
  expect(back.bar.top, 'the top bar is back').toBeCloseTo(0, 0);
  // Whole again; a notice that stood over the search on the first screen has scrolled away.
  expect(back.fixed).toBeLessThanOrEqual(first.fixed + 0.5);
  if (back.chips.bottom > 0) expect(back.chips.bottom, 'the chips are back under the search').toBeGreaterThanOrEqual(back.search.bottom + 47.5);
  expect(back.where.shown).toBe(false);
  expect(await places()).toEqual(before);
  await scrollTo(page, 0);
  expect((await measure(page)).items).toBe(first.items);
}

/** What a person sees of the heading of the groups (issue #1397): where it stands, and whether each name is on top of every bar. */
const groupedHeading = (page: Page) =>
  page.evaluate(() => {
    const search = document.querySelector('.lh-search')?.getBoundingClientRect().bottom ?? 0;
    const head = document.querySelector('.lh-heads')?.getBoundingClientRect();
    const tabs = document.querySelector('.tab-bar')?.getBoundingClientRect().top ?? 0;
    // What a finger would touch in the middle of each name: the name itself, never a bar drawn over it.
    const names = [...document.querySelectorAll<HTMLElement>('.lh-heads .ps-headings > span:not(.ps-first)')].map((n) => {
      const r = n.getBoundingClientRect();
      const top = document.elementFromPoint(r.right - 4, r.top + r.height / 2);
      return { text: n.textContent ?? '', shown: top !== null && (n.contains(top) || top.contains(n)) && top.closest('.lh-heads') !== null };
    });
    const lines = [...document.querySelectorAll('.sw-line')].map((l) => l.getBoundingClientRect()).filter((r) => r.top >= (head?.bottom ?? 0) - 1 && r.bottom <= tabs + 1);
    return { search, headTop: head?.top ?? 0, headBottom: head?.bottom ?? 0, names, lines: lines.length };
  });

/** The two names of the amounts stay in view, clear of the search, while the header slides away and back; at most 100px stays. */
export async function checkGroupedHeading(page: Page, name: string, least = 9): Promise<void> {
  const both = [{ text: 'You paid', shown: true }, { text: 'Sells for', shown: true }];
  for (const y of [60, 140, 220, 300, 420, 1500]) {
    await scrollTo(page, y);
    const m = await groupedHeading(page);
    expect(m.names, `${name} at ${y}px`).toEqual(both);
    expect(m.headTop, `${name} at ${y}px, under the search`).toBeGreaterThanOrEqual(m.search - 2);
  }
  const down = await groupedHeading(page);
  console.log(`${name}: ${Math.round(down.headBottom)}px fixed, ${down.lines} whole groups`);
  expect(down.headBottom, 'what stays fixed, headings included').toBeLessThanOrEqual(100);
  expect(down.lines).toBeGreaterThanOrEqual(least);
  await scrollTo(page, 1400);
  const back = await groupedHeading(page);
  expect(back.names, `${name}, on the way up`).toEqual(both);
  expect(back.headTop).toBeGreaterThanOrEqual(back.search - 2);
}
