import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Group by amount on All sales (issue #983) in a real browser, on a phone 360, 390 and 412 wide: each distinct amount is a 48px
// header as wide as the list, the amount as "UGX 125,000" with the group's total and count, in tabular figures, smallest first;
// the headers stand 8px apart, as do Expand all and Collapse all (48px each); one border width all round and no gradient, so no
// coloured edge stripe; the page never scrolls sideways, not even for a long buyer name or a nine figure amount. With 40 distinct
// amounts every header starts closed. The page is layout/sales-amounts.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(width: number, extra = ''): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: 860 }, hasTouch: true, isMobile: true });
  await openLayout(page, `layout/sales-amounts.html${extra}`, page.locator('.rt-amount-group').first());
  await settle(page.locator('.rt-amounts'));
  return page;
}

const heads = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.rt-amount-group')].map((g) => {
      const head = g.querySelector<HTMLElement>('.rt-group-head');
      const box = head?.getBoundingClientRect();
      const s = getComputedStyle(g);
      const title = g.querySelector<HTMLElement>('.rt-group-title');
      const total = g.querySelector<HTMLElement>('.rt-group-total');
      const outer = g.getBoundingClientRect();
      return {
        titleLeft: (title?.getBoundingClientRect().left ?? 0) - (box?.left ?? 0),
        top: outer.top, bottom: outer.bottom, left: outer.left, right: outer.right,
        height: box?.height ?? 0, width: box?.width ?? 0,
        title: title?.textContent ?? '', total: total?.textContent ?? '', expanded: head?.getAttribute('aria-expanded'),
        tabular: [title, total].filter(Boolean).every((el) => getComputedStyle(el as HTMLElement).fontVariantNumeric.includes('tabular-nums')),
        edges: new Set([s.borderLeftWidth, s.borderRightWidth, s.borderTopWidth, s.borderBottomWidth]).size,
        colours: new Set([s.borderLeftColor, s.borderRightColor, s.borderTopColor, s.borderBottomColor]).size,
        gradient: s.backgroundImage !== 'none' || (head ? getComputedStyle(head).backgroundImage !== 'none' : false),
      };
    }),
  );

const pageWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

describe.each([360, 390, 412])('Group by amount on a phone %ipx wide (#983)', (width) => {
  it('draws 48px headers 8px apart, smallest first, with the money as UGX 125,000 in tabular figures', async () => {
    const page = await open(width);
    expect(await pageWidth(page), 'the page never scrolls sideways').toBeLessThanOrEqual(width);
    const all = await heads(page);
    expect(all.map((h) => [h.title, h.total])).toEqual([
      ['UGX 10,000', 'Total UGX 20,000'],
      ['UGX 125,000', 'Total UGX 125,000'],
      ['UGX 987,654,321', 'Total UGX 987,654,321'],
    ]);
    for (const h of all) {
      expect(h.height, '48px target').toBeGreaterThanOrEqual(48);
      expect(h.right, 'inside the phone').toBeLessThanOrEqual(width);
      expect(h.tabular, 'tabular figures').toBe(true);
      expect(h.edges, 'no coloured edge stripe: one border width all round').toBe(1);
      expect(h.colours, 'no coloured edge stripe: one border colour all round').toBe(1);
      expect(h.gradient, 'no gradient').toBe(false);
      expect(h.expanded, 'few amounts start open').toBe('true');
      expect(h.titleLeft, 'the amount at the start of its header').toBeLessThanOrEqual(24);
    }
    all.slice(1).forEach((h, i) => expect(Math.round(h.top - (all[i]?.bottom ?? 0)), '8px between groups').toBeGreaterThanOrEqual(8));
    const buttons = await page.locator('.rt-amounts-controls button').evaluateAll((els) => els.map((b) => b.getBoundingClientRect().toJSON() as DOMRect));
    expect(buttons).toHaveLength(2);
    for (const b of buttons) {
      expect(b.height, '48px target').toBeGreaterThanOrEqual(48);
      expect(b.width, '48px target').toBeGreaterThanOrEqual(48);
    }
    const [a, b] = buttons;
    const apart = a && b && Math.round(b.top) === Math.round(a.top) ? b.left - a.right : (b?.top ?? 0) - (a?.bottom ?? 0);
    expect(Math.round(apart), '8px between Expand all and Collapse all').toBeGreaterThanOrEqual(8);
    const choice = await page.getByText('Group by amount', { exact: true }).boundingBox();
    expect(choice?.height ?? 0, 'the Group by amount choice is a 48px target').toBeGreaterThanOrEqual(48);
    expect((choice?.x ?? 0) + (choice?.width ?? 0), 'the choice inside the phone').toBeLessThanOrEqual(width);
    const text = await page.locator('.rt-amounts').innerText();
    expect(text, 'no dashes in the words').not.toMatch(/[\u2013\u2014]| - /);
    await page.close();
  });

  it('shows the profit view with the sales with no profit figure last, and keeps a closed group to its header', async () => {
    const page = await open(width, '?view=profit');
    const all = await heads(page);
    expect(all.map((h) => [h.title, h.total])).toEqual([['UGX 2,000', 'Total UGX 4,000'], ['UGX 25,000', 'Total UGX 25,000'], ['No profit figure', '']]);
    await page.getByRole('button', { name: 'Collapse all' }).click();
    for (const h of await heads(page)) {
      expect(h.height).toBeGreaterThanOrEqual(48);
      expect(h.expanded).toBe('false');
    }
    expect(await page.locator('.rt-amount-group .rt-card').count()).toBe(0);
    expect(await pageWidth(page)).toBeLessThanOrEqual(width);
    await page.close();
  });

  it('starts 40 distinct amounts closed, each a 48px header inside the phone', async () => {
    const page = await open(width, '?many=1');
    const all = await heads(page);
    expect(all).toHaveLength(40);
    expect(all.every((h) => h.expanded === 'false')).toBe(true);
    expect(all.every((h) => h.height >= 48 && h.right <= width)).toBe(true);
    expect(await page.locator('.rt-card').count()).toBe(0);
    expect(await pageWidth(page)).toBeLessThanOrEqual(width);
    await page.close();
  });
});
