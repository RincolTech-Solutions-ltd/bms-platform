import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { largeTextOffenders, offenders } from './amount-checks';
import { openLayout, settle } from './open';

// The reports on a phone (issue #1410, docs/ui-rules.md rule 59), at the sizes the issue sets, 412 by 915 and 360 by 760: under the
// one-row bar the first figure is at most 260px down with at most two controls over it (the two drill-downs say theirs), the shop is named once in the bar, every
// amount of nine digits is whole, targets are 48px, and a report with nothing in it says so in one line.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(width: number, height: number, params: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await openLayout(page, `layout/report-pages.html?${params}`, page.locator('main h1'));
  await page.waitForFunction(() => !document.querySelector('main [aria-busy="true"], main .loading, main .skeleton'));
  await settle(page.locator('main'));
  return page;
}

/** How far down the first figure starts (an amount, or `words`), and how many controls stand over it in the page. */
const first = (page: Page, words = '') =>
  page.evaluate((said) => {
    const main = document.querySelector('main') as HTMLElement;
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    let top = Infinity;
    for (let n = walker.nextNode(); n && top === Infinity; n = walker.nextNode()) {
      const el = n.parentElement as HTMLElement;
      if (el.closest('.visually-hidden, option') || !el.checkVisibility()) continue;
      if (said ? n.textContent?.includes(said) : /UGX/.test(n.textContent ?? '')) top = el.getBoundingClientRect().top;
    }
    const over = [...main.querySelectorAll<HTMLElement>('button, select, input, a, summary')].filter((e) => e.checkVisibility() && e.getBoundingClientRect().bottom <= top);
    return { top: Math.round(top), over: over.filter((e) => e.getAttribute('role') !== 'tab').map((e) => e.getAttribute('aria-label') ?? e.textContent ?? '') };
  }, words);

// The first figure of Stock health is how many items to buy. Over All sales stand its days, Filter, Cash or Profit and Group by, in two rows;
// the Cash book opens on today (issue #1511), so over its answer stand only its days and, on their row, By shop (issue #1873).
// Past purchases has its days, By shop and the small Show and group icon, which alone holds voided purchases and the list.
const REPORTS = [
  { name: 'sales', controls: 5 }, { name: 'credit-sales', controls: 1 }, { name: 'purchases', controls: 3 }, { name: 'cash', controls: 2 }, { name: 'profit', controls: 1 }, { name: 'evening', controls: 1 }, { name: 'analysis', controls: 2 }, { name: 'margins', controls: 2 },
  { name: 'health', controls: 1, words: 'To buy now' }, { name: 'credit', controls: 1 }, { name: 'controls', controls: 2 }, { name: 'orders', controls: 1 }, { name: 'insights', controls: 2 },
];

describe.each([[412, 915], [360, 760]])('the reports at %i by %i', (width, height) => {
  it.each(REPORTS)('$name starts with its figure', async ({ name, controls, words }) => {
    const page = await open(width, height, `page=${name}`);
    const m = await first(page, words);
    console.info(`${name} at ${width}: the first figure ${m.top}px down, under ${m.over.length} controls`);
    expect(m.top, 'how far down the first figure is').toBeLessThanOrEqual(260);
    expect(m.over.length, m.over.join(' | ')).toBeLessThanOrEqual(controls);
    expect(await page.locator('.staff-bar .breadcrumbs').count(), 'the bar is one row').toBe(0);
    const small = await page.locator('.page-title button, .rh-row button').evaluateAll((all) => all.map((e) => ({ name: e.getAttribute('aria-label') ?? e.textContent, box: e.getBoundingClientRect() })).filter((e) => e.box.height < 47.5 || e.box.width < 47.5).map((e) => e.name));
    expect(small, 'targets under 48px').toEqual([]);
    expect([...(await offenders(page)).bad, ...(width === 360 ? await largeTextOffenders(page) : [])]).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });

  it.each([['sales', 'No sales in these days.'], ['credit-sales', 'No customer owes you now.'], ['purchases', 'No purchases in these days.'], ['evening', 'No sales yet today'], ['controls', 'found nothing in these days.'], ['orders', 'Delivery fees taken'], ['health', 'Nothing needs buying at this pace.']])('%s with nothing in it says so near the top', async (name, words) => {
    const page = await open(width, height, `page=${name}&quiet=1`);
    expect((await first(page, words)).top).toBeLessThanOrEqual(300);
    await page.close();
  });

  it('keeps the head on the phone with a large font', async () => {
    const page = await open(width, height, 'page=analysis&font=1.5');
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});
