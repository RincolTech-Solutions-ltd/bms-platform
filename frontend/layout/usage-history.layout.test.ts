import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// Past usage and damage on a phone 412 wide (issue #145), at the default and a large font size: a long item name and code, a
// long reason and a large value stay inside each card, the item list's long options do not widen the page, nothing scrolls
// sideways, figures are tabular, and the empty list shows its one action as a full 48px target.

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
  const ready = extra.includes('empty') ? page.getByText('Nothing was used or damaged in these dates.') : page.locator('[data-testid="usage-row"]').first();
  return openLayout(page, `layout/usage-history.html?font=${font}${extra}`, ready);
}

const pageWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

describe.each([1, 2])('Past usage and damage at 412px, font scale %i', (font) => {
  it('keeps every card, its long name, code, reason and value inside the phone', async () => {
    const page = await open(font);
    expect(await pageWidth(page), 'page width').toBeLessThanOrEqual(WIDTH);
    const cards = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="usage-row"]')].map((card) => {
        const box = card.getBoundingClientRect();
        const style = getComputedStyle(card);
        return {
          right: box.right,
          over: [...card.querySelectorAll<HTMLElement>('*')].filter((e) => e.getBoundingClientRect().right > box.right + 0.5).map((e) => e.tagName),
          edges: new Set([style.borderLeftWidth, style.borderRightWidth, style.borderTopWidth, style.borderBottomWidth]).size,
          tabular: getComputedStyle(card).fontVariantNumeric.includes('tabular-nums'),
          gradient: style.backgroundImage !== 'none',
        };
      }),
    );
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(card.right, 'card inside the phone').toBeLessThanOrEqual(WIDTH);
      expect(card.over, 'nothing past the card').toEqual([]);
      expect(card.edges, 'no side or top stripe: one border width all round').toBe(1);
      expect(card.tabular, 'tabular figures').toBe(true);
      expect(card.gradient, 'no gradient').toBe(false);
    }
    await page.close();
  });

  // JUSTIFICATION-A3: the 412px case of the Found missing list issue #863 adds to this page.
  it.each([false, true])('Found missing (#863), seller %s: the count line stays inside the phone, Show used and damaged is a 48px target', async (seller) => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/usage-history.html?font=${font}&missing=1${seller ? '&seller=1' : ''}`, page.locator('[data-testid="missing-row"]').first());
    expect(await pageWidth(page), 'page width').toBeLessThanOrEqual(WIDTH);
    const card = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="missing-row"]') as HTMLElement;
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        right: box.right,
        over: [...el.querySelectorAll<HTMLElement>('*')].filter((e) => e.getBoundingClientRect().right > box.right + 0.5).map((e) => e.tagName),
        edges: new Set([style.borderLeftWidth, style.borderRightWidth, style.borderTopWidth, style.borderBottomWidth]).size,
        tabular: style.fontVariantNumeric.includes('tabular-nums'),
        text: el.textContent ?? '',
      };
    });
    expect(card.right, 'card inside the phone').toBeLessThanOrEqual(WIDTH);
    expect(card.over, 'nothing past the card').toEqual([]);
    expect(card.edges, 'no side or top stripe: one border width all round').toBe(1);
    expect(card.tabular, 'tabular figures').toBe(true);
    expect(card.text.includes('at buying price'), 'the cost only with profit read').toBe(!seller);
    const back = await page.getByRole('button', { name: 'Show used and damaged' }).boundingBox();
    expect(back?.height ?? 0, 'a 48px target').toBeGreaterThanOrEqual(48);
    expect((back?.x ?? 0) + (back?.width ?? 0)).toBeLessThanOrEqual(WIDTH);
    await page.close();
  });

  it('keeps the page inside the phone with the item list open on long names', async () => {
    const page = await open(font);
    await page.getByLabel('Item (type part of its name or code)').fill('Test');
    await page.locator('#usage-history-item').waitFor();
    expect(await pageWidth(page), 'page width').toBeLessThanOrEqual(WIDTH);
    const select = await page.locator('#usage-history-item').boundingBox();
    expect(select?.x ?? 0).toBeGreaterThanOrEqual(0);
    expect((select?.x ?? 0) + (select?.width ?? 0)).toBeLessThanOrEqual(WIDTH);
    await page.close();
  });

  // JUSTIFICATION-A3: the 412px case of the Grouped view issue #816 asks for, beside the flat list's cases.
  it.each([false, true])('Grouped by shop, month, category and item (#816), seller %s: every header a 48px target inside the phone', async (seller) => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/usage-history.html?font=${font}&grouped=1${seller ? '&seller=1' : ''}`, page.locator('.rt-group-head').first());

    // The level just chosen draws its own header in the same class but outside any .rt-group row (it replaced the
    // list of choices, not a choice within it), so it carries no border or gradient of its own to check here.
    const readHeads = () => page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.rt-group-head')].filter((h) => h.closest('.rt-group')).map((h) => {
        const box = h.getBoundingClientRect();
        const group = getComputedStyle(h.closest('.rt-group') as HTMLElement);
        return {
          right: box.right, height: box.height,
          // Issue #1060: a bare row has one thin divider under it, never a side or top stripe: the sides and the top
          // share one width and the line under the row is no thicker than 1px.
          edges: new Set([group.borderLeftWidth, group.borderRightWidth, group.borderTopWidth]).size + (parseFloat(group.borderBottomWidth) > 1 ? 1 : 0),
          gradient: group.backgroundImage !== 'none' || getComputedStyle(h).backgroundImage !== 'none',
        };
      }),
    );
    const readTotals = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.rt-group-total .num')].map((e) => getComputedStyle(e).fontVariantNumeric));
    let heads: Awaited<ReturnType<typeof readHeads>> = [];
    let totals: string[] = [];
    let words: string[] = [];
    // One screen at a time (issue #1019): the shop, then its month, its category and its item, each level's own
    // headers checked where they are actually drawn, not all stacked on one screen as the old grouped view once kept.
    // The shop with both products (not the one with only the paint) and, under it, the cables category (not paint) are
    // picked by name, so the walk always reaches the extension cable the later assertions are about; its one month and
    // its one item need no such choice.
    // The level just chosen also draws an .rt-group-head, a bare div above the real rows (not inside an .rt-group
    // row the way All and every real choice are), so a plain nth(1) at the month level actually lands on that
    // screen's own All instead of its one real row; scoping to rows inside .rt-group skips that div everywhere.
    const rowAt = (level: number) =>
      level === 0 ? page.locator('.rt-group-head', { hasText: 'Test Branch A' })
        : level === 2 ? page.locator('.rt-group-head', { hasText: /cable/i })
        : page.locator('.rt-group .rt-group-head').nth(1);
    for (let level = 0; level < 4; level++) {
      expect(await pageWidth(page), 'page width').toBeLessThanOrEqual(WIDTH);
      heads = heads.concat(await readHeads());
      totals = totals.concat(await readTotals());
      words = words.concat(await page.locator('.rt-group-head').allTextContents());
      if (level === 3) break;
      // Waiting for the row's own words to go stays unreliable here (a sibling row, or the level just chosen's own
      // header, can read close enough to still match): the breadcrumb names exactly the group just chosen, by this
      // same title alone, so waiting for that crumb to appear is the one direct sign the choice actually landed.
      const row = rowAt(level);
      const title = await row.locator('.rt-group-title').textContent();
      await row.click();
      if (title) await page.getByRole('navigation', { name: 'Where you are' }).getByText(title, { exact: true }).waitFor();
      await page.waitForTimeout(300);
    }

    expect(heads.length).toBeGreaterThanOrEqual(4);
    for (const h of heads) {
      expect(h.right, 'header inside the phone').toBeLessThanOrEqual(WIDTH);
      expect(h.height, '48px target').toBeGreaterThanOrEqual(48);
      expect(h.edges, 'no side or top stripe').toBe(1);
      expect(h.gradient, 'no gradient').toBe(false);
    }
    if (seller) {
      expect(totals, 'no cost for a seller without the profit permission').toEqual([]);
      expect(words.filter((w) => /UGX|buying price/.test(w)), 'no cost words at any level, the item level included').toEqual([]);
      expect(words.some((w) => /^Test extension cable.*12 piece taken out, 1 record: 1 damaged$/.test(w)), 'the item keeps its quantity').toBe(true);
    } else {
      expect(totals.length).toBeGreaterThanOrEqual(4);
      expect(totals.every((v) => v.includes('tabular-nums'))).toBe(true);
    }
    expect(await page.getByText(/taken out, 1 record/).count(), 'the quantity at item level').toBeGreaterThan(0);
    await page.close();
  });

  it('shows the empty list with one action, a full 48px target, inside the phone', async () => {
    const page = await open(font, '&empty=1');
    expect(await pageWidth(page), 'page width').toBeLessThanOrEqual(WIDTH);
    const action = page.getByRole('link', { name: 'Record usage or damage' });
    expect(await action.isVisible()).toBe(true);
    expect((await action.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
    await page.close();
  });
});
