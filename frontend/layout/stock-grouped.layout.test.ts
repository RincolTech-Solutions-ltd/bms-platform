import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';
import { checkGroupedHeading, scrollTo } from './stock-list-checks';

// Stock, Grouped, on a phone 412 and 360 wide (issue #1397, FR-RET-143): two totals side by side under their headings, UGX 999,999,999
// whole on one line, the heading that names the shops still in view after a scroll at each level, and no sideways scroll.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(width: number, params = ''): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true });
  await openLayout(page, `layout/stock-grouped.html?${params}`, page.locator('.sw-line'));
  await settle(page.locator('.sw-head'));
  return page;
}

const measure = (page: Page) =>
  page.evaluate(() => {
    const box = (s: string) => document.querySelector(s)?.getBoundingClientRect();
    return {
      page: document.documentElement.scrollWidth,
      barBottom: Math.max(box('.lh-search')?.bottom ?? 0, box('.lh-heads')?.bottom ?? 0),
      headTop: box('.sw-head')?.top ?? 0,
      headBottom: box('.sw-head')?.bottom ?? 0,
      title: document.querySelector('.sw-title')?.textContent ?? '',
      heads: [...document.querySelectorAll('.sw-head .ps-headings > span')].map((h) => h.getBoundingClientRect().right),
      lines: [...document.querySelectorAll<HTMLElement>('.sw-line')].slice(0, 5).map((l) => ({
        text: l.textContent ?? '',
        height: l.getBoundingClientRect().height,
        figures: [...l.querySelectorAll('.ps-figure')].map((f) => {
          const r = f.getBoundingClientRect();
          const amount = f.querySelector('.sw-amount')?.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, amountLeft: amount?.left ?? 0, amountHeight: amount?.height ?? 0 };
        }),
      })),
    };
  });

describe.each([412, 360])('Stock grouped at %ipx', (width) => {
  it('shows both totals whole, side by side under their headings', async () => {
    const page = await open(width);
    const m = await measure(page);
    expect(m.page, 'page width').toBeLessThanOrEqual(width);
    expect(m.title).toBe('All shops: what your stock is worth');
    expect(m.heads).toHaveLength(2);
    expect(m.lines[1]?.text).toContain('UGX 999,999,999');
    for (const l of m.lines) {
      expect(l.height, l.text).toBeGreaterThanOrEqual(48);
      expect(l.figures, l.text).toHaveLength(2);
      expect(l.figures[0]?.top, l.text).toBe(l.figures[1]?.top);
      l.figures.forEach((f, i) => {
        expect(Math.abs(f.right - (m.heads[i] ?? 0)), l.text).toBeLessThanOrEqual(1);
        expect(f.amountLeft, `cut: ${l.text}`).toBeGreaterThanOrEqual(f.left - 0.5);
        expect(f.amountHeight, `two lines: ${l.text}`).toBeLessThanOrEqual(26);
      });
    }
    await page.close();
  });

  it('keeps the heading in view while the categories, then the shops, scroll', async () => {
    const page = await open(width);
    await scrollTo(page, 1500);
    await settle(page.locator('.sw-head'));
    const down = await measure(page);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
    expect(Math.abs(down.headTop - down.barBottom), `${down.headTop} under ${down.barBottom}`).toBeLessThanOrEqual(3);
    expect(down.headBottom).toBeLessThan(915 / 2);
    await page.getByRole('button', { name: /^Test extension cables/ }).click();
    await page.getByRole('list', { name: 'Shops' }).waitFor();
    await settle(page.locator('.sw-head'));
    const shops = await measure(page);
    expect(shops.title).toContain('All shops, Test extension cables');
    expect(shops.page).toBeLessThanOrEqual(width);
    await page.close();
  });

  // Issue #1395 (review of #1400): the header over it slides, so the heading goes with it, both ways.
  it.each(['no-preference', 'reduce'] as const)('keeps the two names of the amounts in view while the header slides away and back, reduced motion: %s', async (reducedMotion) => {
    const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true, reducedMotion });
    await openLayout(page, 'layout/stock-grouped.html?', page.locator('.sw-line'));
    await checkGroupedHeading(page, `Grouped, ${reducedMotion} at ${width}px`);
    await page.close();
  });

  // Turned on its side the phone is as wide as a laptop and gets the laptop's bars, then new ones when it is turned back.
  it.each(['upright', 'on its side'])('keeps them in view after the phone is turned, opened %s', async (first) => {
    const upright = { width, height: 915 };
    const side = { width: 915, height: width };
    const page = await browser.newPage({ viewport: first === 'upright' ? upright : side, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/stock-grouped.html?', page.locator('.sw-line'));
    await page.setViewportSize(side);
    await page.locator('.find-bar').waitFor();
    await page.setViewportSize(upright);
    await page.locator('.lh-search').waitFor();
    await settle(page.locator('.sw-head'));
    await checkGroupedHeading(page, `Grouped, turned, opened ${first} at ${width}px`);
    await page.close();
  });

  it('cuts a long shop name in the heading before the category opened', async () => {
    const page = await open(width);
    await page.getByRole('button', { name: /^Test batteries/ }).click();
    await page.getByRole('button', { name: /^Another shop with a rather long name/ }).click();
    await page.locator('.sw-category').waitFor();
    await settle(page.locator('.sw-head'));
    const m = await page.evaluate(() => {
      const of = (s: string) => {
        const el = document.querySelector<HTMLElement>(s);
        return { cut: (el?.scrollWidth ?? 0) > (el?.clientWidth ?? 0), right: el?.getBoundingClientRect().right ?? 0, width: el?.clientWidth ?? 0, height: el?.getBoundingClientRect().height ?? 0 };
      };
      return { shop: of('.sw-shop'), category: of('.sw-category') };
    });
    expect(m.category.cut, 'the category is whole').toBe(false);
    expect(m.category.right).toBeLessThanOrEqual(width);
    expect(m.shop.cut, 'the shop is cut').toBe(true);
    expect(m.shop.width).toBeGreaterThan(40);
    expect(m.shop.height).toBeLessThanOrEqual(26);
    await page.close();
  });

  it('shows one shop, and the shops first, with both totals and the heading in view after a scroll', async () => {
    const one = await open(width, 'one=1');
    const shop = await measure(one);
    expect(shop.page).toBeLessThanOrEqual(width);
    expect(shop.title).toMatch(/: what your stock is worth$/);
    expect(shop.title).not.toContain('All shops');
    for (const l of shop.lines) expect(l.figures, l.text).toHaveLength(2);
    await scrollTo(one, 1500);
    await settle(one.locator('.sw-head'));
    const down = await measure(one);
    expect(Math.abs(down.headTop - down.barBottom)).toBeLessThanOrEqual(3);
    await one.close();

    const first = await open(width, 'first=shop');
    const shops = await measure(first);
    expect(shops.title).toBe('All shops: what your stock is worth');
    expect(shops.lines[0]?.text).toContain('All shops');
    for (const l of shops.lines) for (const f of l.figures) expect(f.amountHeight, l.text).toBeLessThanOrEqual(26);
    await first.getByRole('button', { name: /^Another shop with a rather long name/ }).click();
    await first.getByRole('list', { name: 'Categories' }).waitFor();
    await settle(first.locator('.sw-head'));
    const inside = await measure(first);
    expect(inside.title).toContain('Another shop with a rather long name');
    expect(inside.page).toBeLessThanOrEqual(width);
    await first.close();
  });

  it('gives each total its own named line at twice the text size, with no sideways scroll', async () => {
    const page = await open(width, 'font=2');
    const m = await measure(page);
    expect(m.page).toBeLessThanOrEqual(width);
    const names = await page.locator('.sw-line').first().locator('.ps-figure-name').evaluateAll((all) => all.map((n) => n.getBoundingClientRect().width));
    expect(names).toHaveLength(2);
    for (const w of names) expect(w).toBeGreaterThan(40);
    for (const l of m.lines) for (const f of l.figures) expect(f.amountLeft, l.text).toBeGreaterThanOrEqual(0);
    await page.close();
  });

  it('draws no heading and no gap for amounts a person may not see', async () => {
    const page = await open(width, 'role=sales');
    const m = await measure(page);
    // The mock's seller is kept to some shops.
    expect(m.title).toBe('Your shops: your stock');
    expect(m.heads).toHaveLength(0);
    for (const l of m.lines) expect(l.figures, l.text).toHaveLength(0);
    expect(await page.locator('.rt-groups').textContent()).not.toContain('UGX');
    await page.close();
  });
});
