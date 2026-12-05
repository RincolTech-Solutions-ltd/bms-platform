import { chromium, type Browser, type Locator } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// The expense records grouped with a total at every level (issue #816) on a phone 412 wide: shop, year, month, category and day
// headers are 48px targets inside the phone, a long category name and a large total wrap instead of widening the page, every
// total is in tabular figures, and a group has one border width all round and no gradient. The page is layout/cash-totals.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 412;

describe('cash book totals at 412px (#816)', () => {
  it('keeps every group header, its total and its words inside the phone', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/cash-totals.html', page.locator('.rt-group-head').first());

    // The level just chosen draws its own header in the same class but outside any .rt-group row (it replaced the
    // list of choices, not a choice within it), so it carries no border or gradient of its own to check here.
    const readHeads = () => page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.rt-group-head')].filter((h) => h.closest('.rt-group')).map((h) => {
        const box = h.getBoundingClientRect();
        const group = getComputedStyle(h.closest('.rt-group') as HTMLElement);
        return {
          right: box.right, height: box.height,
          over: [...h.querySelectorAll<HTMLElement>('*')].filter((e) => e.getBoundingClientRect().right > box.right + 0.5).map((e) => e.textContent),
          edges: new Set([group.borderLeftWidth, group.borderRightWidth, group.borderTopWidth, group.borderBottomWidth]).size,
          gradient: group.backgroundImage !== 'none' || getComputedStyle(h).backgroundImage !== 'none',
        };
      }),
    );
    const readTotals = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.rt-group-total .num')].map((e) => getComputedStyle(e).fontVariantNumeric));
    let heads: Awaited<ReturnType<typeof readHeads>> = [];
    let totals: string[] = [];
    // JUSTIFICATION-A3: the first diagnostic (an element whose own right edge exceeds the phone) found nothing, so
    // this one instead finds whichever element's own scrollWidth exceeds its clientWidth (a container overflowing
    // its own box, clipped or not) or whose right edge is widest, over html and body themselves too this time.
    const widest = () => page.evaluate((limit) => {
      const all = [document.documentElement, document.body, ...document.querySelectorAll<HTMLElement>('*')];
      const overflowing = all.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => ({
        tag: e.tagName, cls: e.className, text: (e.textContent ?? '').slice(0, 60), scrollWidth: e.scrollWidth, clientWidth: e.clientWidth,
        display: getComputedStyle(e).display,
      }));
      const rightmost = all.map((e) => ({ tag: e.tagName, cls: e.className, text: (e.textContent ?? '').slice(0, 60), right: e.getBoundingClientRect().right }))
        .filter((e) => e.right > limit).sort((a, b) => b.right - a.right)[0];
      return { overflowing: overflowing.slice(0, 10), rightmost };
    }, WIDTH);
    const visit = async () => {
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      if (scrollWidth > WIDTH) expect(await widest(), `page width ${scrollWidth}`).toBeUndefined();
      const hs = await readHeads();
      for (const h of hs) {
        expect(h.right, 'header inside the phone').toBeLessThanOrEqual(WIDTH);
        expect(h.height, '48px target').toBeGreaterThanOrEqual(48);
        expect(h.over, 'nothing past the header').toEqual([]);
        expect(h.edges, 'no side or top stripe').toBe(1);
        expect(h.gradient, 'no gradient').toBe(false);
      }
      heads = heads.concat(hs);
      totals = totals.concat(await readTotals());
    };
    // A handle's own waitForElementState('hidden') throws instead of resolving when the click already removed it by
    // the time this runs (the state update is local and synchronous, no network to await); a fresh locator for the
    // row's own words, waited for detached, succeeds whichever side of that race this lands on (scoped to button,
    // never the bare div the level just chosen draws for itself, which can repeat the very row's own words).
    const open = async (row: Locator) => {
      const label = (await row.textContent())?.trim();
      await row.click();
      if (label) await page.locator('button', { hasText: label }).first().waitFor({ state: 'detached' });
      await page.waitForTimeout(300);
    };

    // The newest record opens on arrival, down to its own day (issue #1019's startOpen): whichever category sorts
    // first alphabetically there (Rent, not the long one) and its day, already one header to check.
    await visit();

    // Back to the top: both shops, with the voided record left out of the total and counted apart.
    await open(page.getByRole('button', { name: 'All records' }));
    await visit();
    const shopA = (await page.locator('.rt-group-head', { hasText: 'Test Branch A' }).textContent()) ?? '';
    const shopB = (await page.locator('.rt-group-head', { hasText: 'Test Branch B' }).textContent()) ?? '';
    expect(shopA, 'the first shop totals what was spent, the voided record left out').toContain('UGX 987,656,321');
    expect(shopA).toContain('Spent in 2 expenses, 1 voided (not counted)');
    expect(shopB).toContain('UGX 4,000');
    expect(shopB).toContain('Spent in 1 expense');

    // Shop A, down through its year and month (one each, so a plain nth(1) reaches them) to its categories: the long
    // name and the large total this test is for are rows there, not drilled into any further.
    await open(page.locator('.rt-group-head', { hasText: 'Test Branch A' }));
    await visit();
    await open(page.locator('.rt-group-head').nth(1));
    await visit();
    await open(page.locator('.rt-group-head').nth(1));
    await visit();

    expect(heads.length).toBeGreaterThanOrEqual(4);
    expect(totals.length).toBeGreaterThanOrEqual(3);
    expect(totals.every((v) => v.includes('tabular-nums'))).toBe(true);
    await page.close();
  });
});
