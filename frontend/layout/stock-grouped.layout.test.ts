import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';
import { checkGroupedHeading, scrollTo } from './stock-list-checks';

// Stock by category on a phone 412 and 360 wide (issues #1397 and #1444): one line a row, amounts of nine digits whole under their
// headings with the name giving way, about ten categories on opening, the headings in view after a scroll, no sideways scroll; and the
// two sheets, how the stock is shown and Export, inside the screen.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(width: number, params = '', height = 915): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await openLayout(page, `layout/stock-grouped.html?${params}`, page.locator('.sw-line'));
  await settle(page.locator('.lh-heads'));
  return page;
}

const measure = (page: Page) =>
  page.evaluate(() => {
    const tabs = document.querySelector('.tab-bar')?.getBoundingClientRect().top ?? 0;
    const lines = [...document.querySelectorAll<HTMLElement>('.sw-line')];
    return {
      page: document.documentElement.scrollWidth,
      whole: lines.filter((l) => l.getBoundingClientRect().bottom <= tabs + 1).length,
      heads: [...document.querySelectorAll('.lh-heads .ps-headings > span')].map((h) => ({ text: h.textContent ?? '', right: h.getBoundingClientRect().right, wide: h.scrollWidth - h.clientWidth })),
      lines: lines.slice(0, 5).map((l) => {
        const words = l.querySelector<HTMLElement>('.sw-words');
        return {
          text: l.textContent ?? '',
          height: l.getBoundingClientRect().height,
          name: { right: words?.getBoundingClientRect().right ?? 0, width: words?.clientWidth ?? 0, height: words?.clientHeight ?? 0 },
          figures: [...l.querySelectorAll('.ps-figure')].map((f) => {
            const r = f.getBoundingClientRect();
            const amount = f.querySelector('.sw-amount')?.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, amountLeft: amount?.left ?? 0, amountHeight: amount?.height ?? 0 };
          }),
        };
      }),
    };
  });

describe.each([412, 360])('Stock by category at %ipx', (width) => {
  it('keeps a row to one line, its amounts of nine digits whole under their headings, and the name gives way', async () => {
    const page = await open(width);
    const m = await measure(page);
    expect(m.page, 'page width').toBeLessThanOrEqual(width);
    expect(m.heads.map((h) => h.text)).toEqual(['Worth, UGX', 'You paid', 'Sells for']);
    expect(m.lines[0]?.text).toContain('All 1,127 items');
    expect(m.lines[2]?.text).toContain('999,999,999');
    for (const h of m.heads) expect(h.wide, h.text).toBeLessThanOrEqual(0);
    // The total's name is whole.
    expect(await page.locator('.sw-total .sw-words').evaluate((w) => w.scrollWidth - w.clientWidth)).toBeLessThanOrEqual(1);
    for (const l of m.lines) {
      expect(l.height, l.text).toBeGreaterThanOrEqual(47.5);
      expect(l.height, `two lines: ${l.text}`).toBeLessThanOrEqual(56);
      expect(l.name.height, `the name on two lines: ${l.text}`).toBeLessThanOrEqual(26);
      expect(l.name.width, `no name left: ${l.text}`).toBeGreaterThanOrEqual(70);
      expect(l.figures, l.text).toHaveLength(2);
      l.figures.forEach((f, i) => {
        expect(Math.abs(f.right - (m.heads[i + 1]?.right ?? 0)), l.text).toBeLessThanOrEqual(1);
        expect(f.amountLeft, `cut: ${l.text}`).toBeGreaterThanOrEqual(f.left - 0.5);
        expect(f.amountLeft, `over the name: ${l.text}`).toBeGreaterThanOrEqual(l.name.right);
        expect(f.amountHeight, `two lines: ${l.text}`).toBeLessThanOrEqual(26);
      });
    }
    await page.close();
  });

  it('draws each row a shade apart from the one before, the total apart from both, with no line between the rows', async () => {
    const page = await open(width);
    const rows = await page.locator('.sw-list > li').evaluateAll((all) => all.slice(0, 5).map((l) => { const c = getComputedStyle(l); return { shade: c.backgroundColor, line: c.borderBottomWidth }; }));
    const [total, one, two, three, four] = rows.map((r) => r.shade);
    expect(new Set([total, one, two]).size).toBe(3);
    expect([three, four]).toEqual([one, two]);
    for (const r of rows.slice(1)) expect(r.line).toBe('0px');
    await page.close();
  });

  it('opens on about ten categories', async () => {
    const height = width > 400 ? 915 : 760;
    const page = await open(width, '', height);
    const m = await measure(page);
    console.log(`By category at ${width} by ${height}: ${m.whole} whole rows, the total among them`);
    expect(m.whole).toBeGreaterThanOrEqual(width > 400 ? 11 : 8);
    await page.close();
  });

  // Issue #1395 (review of #1400): the headings are in the header, which slides.
  it.each(['no-preference', 'reduce'] as const)('keeps the two names of the amounts in view while the header slides away and back, reduced motion: %s', async (reducedMotion) => {
    const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true, reducedMotion });
    await openLayout(page, 'layout/stock-grouped.html?', page.locator('.sw-line'));
    await checkGroupedHeading(page, `By category, ${reducedMotion} at ${width}px`);
    await page.close();
  });

  // Turned on its side the phone is as wide as a laptop and gets the laptop's page, then the phone's again when it is turned back.
  it.each(['upright', 'on its side'])('keeps them in view after the phone is turned, opened %s', async (first) => {
    const upright = { width, height: 915 };
    const side = { width: 915, height: width };
    const page = await browser.newPage({ viewport: first === 'upright' ? upright : side, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/stock-grouped.html?', page.locator('.sw-line'));
    await page.setViewportSize(side);
    await page.locator('.find-bar').waitFor();
    await page.setViewportSize(upright);
    await page.locator('.lh-search').waitFor();
    await settle(page.locator('.lh-heads'));
    await checkGroupedHeading(page, `By category, turned, opened ${first} at ${width}px`);
    await page.close();
  });

  it('goes on to the shops of a category, and names both once the top bar is away', async () => {
    const page = await open(width);
    await page.getByRole('button', { name: /^Test extension cables/ }).click();
    await page.getByRole('list', { name: 'Shops' }).waitFor();
    await settle(page.locator('.lh-heads'));
    expect((await measure(page)).page).toBeLessThanOrEqual(width);
    expect(await page.locator('.lh-where').textContent()).toContain('All shops, Test extension cables');
    await page.close();
  });

  it.each(['one=1', 'first=shop'])('draws one shop, and the shops first, the same way: %s', async (params) => {
    const page = await open(width, params);
    const m = await measure(page);
    expect(m.page).toBeLessThanOrEqual(width);
    for (const l of m.lines) for (const f of l.figures) expect(f.amountHeight, l.text).toBeLessThanOrEqual(26);
    await scrollTo(page, 1500);
    expect((await measure(page)).heads).toHaveLength(3);
    await page.close();
  });

  it('gives each amount its own named line at twice the text size, with no sideways scroll', async () => {
    const page = await open(width, 'font=2');
    const m = await measure(page);
    expect(m.page).toBeLessThanOrEqual(width);
    const names = await page.locator('.sw-line').first().locator('.ps-figure-name').evaluateAll((all) => all.map((n) => n.getBoundingClientRect().width));
    expect(names).toHaveLength(2);
    for (const w of names) expect(w).toBeGreaterThan(40);
    await page.close();
  });

  it('draws no heading and no amount for a person who may not see them', async () => {
    const page = await open(width, 'role=sales');
    const m = await measure(page);
    expect(m.heads).toHaveLength(0);
    for (const l of m.lines) expect(l.figures, l.text).toHaveLength(0);
    expect(await page.locator('.rt-groups').textContent()).not.toContain('UGX');
    await page.close();
  });

  it('chooses how the stock is shown with one tap, and Export stands beside the account, each sheet inside the screen', async () => {
    const page = await open(width);
    const inside = async (name: string) => {
      const sheet = page.getByRole('dialog', { name });
      await sheet.waitFor();
      await settle(page.locator('.sheet-panel'));
      expect(await sheet.locator('.sheet-body').evaluate((s) => s.scrollWidth - s.clientWidth)).toBeLessThanOrEqual(0);
      return sheet;
    };
    const exporting = await page.locator('.staff-bar-top [data-tour="report-export"]').boundingBox();
    const account = await page.locator('.top-menu-button').boundingBox();
    expect(Math.min(exporting?.width ?? 0, exporting?.height ?? 0)).toBeGreaterThanOrEqual(47.5);
    expect((account?.x ?? 0) - ((exporting?.x ?? 0) + (exporting?.width ?? 0))).toBeGreaterThanOrEqual(7.5);
    await page.getByRole('button', { name: 'Export' }).click();
    const files = await inside('Export this list');
    for (const icon of await files.locator('.file-icon').all()) expect((await icon.boundingBox())?.x ?? 0).toBeGreaterThanOrEqual(16);
    await files.getByRole('button', { name: 'Close' }).click();
    const menu = page.getByRole('button', { name: 'Show stock: By category' });
    const box = await menu.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(47.5);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    await menu.click();
    const ways = await inside('Show stock');
    for (const row of await ways.locator('.pick-row').all()) expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(47.5);
    await ways.getByRole('button', { name: /^By shop/ }).click();
    await page.getByRole('list', { name: 'Shops' }).getByRole('button', { name: /^Test Shop One/ }).waitFor();
    await page.close();
  });
});
