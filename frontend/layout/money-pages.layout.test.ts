import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Issue #1142 (ADR-169, docs/ui-rules.md rule 49) on a phone 412 wide: a money list or report page is only the list. Nothing sits
// between the page title and the period picker; the button that adds stands in the bar over the bottom tabs, its words on it (issue
// #1506, ADR-229); and scrolled to the end the page's last row stays clear of the bar, so it never hides a row. The page is layout/money-pages.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 412;
const HEIGHT = 915;

describe.each(['expenses', 'report', 'savings', 'banking', 'bankingReport', 'withdrawals', 'advances'])('the %s page at 412px (#1142)', (name) => {
  it('starts with the period, keeps the button that adds above the tabs and never hides the last row under it', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/money-pages.html?page=${name}${name === 'advances' ? '&tab=all' : ''}`, page.locator('.action-bar .rt-primary'));
    // The app's own font, not the wider one drawn while it loads (issue #775).
    await settle(page.locator('main'));

    // Nothing between the title and the days button beside it: the page starts with the period, then the list.
    const between = await page.evaluate(() => {
      const h1 = document.querySelector('main h1');
      const picker = document.querySelector('main .page-title .rh-days');
      if (!h1 || !picker) return ['missing title or days'];
      const out: string[] = [];
      const walker = document.createTreeWalker(document.querySelector('main') as HTMLElement, NodeFilter.SHOW_ELEMENT);
      let started = false;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const el = n as HTMLElement;
        if (el === h1) { started = true; continue; }
        if (el === picker) break;
        if (!started || h1.contains(el) || el.contains(picker)) continue;
        const box = el.getBoundingClientRect();
        if (box.height > 0 && getComputedStyle(el).position !== 'fixed') out.push(`${el.tagName.toLowerCase()}.${el.className}: ${el.textContent?.slice(0, 40)}`);
      }
      return out;
    });
    expect(between, 'nothing between the title and the days').toEqual([]);

    const add = page.locator('.action-bar .rt-primary');
    expect((await add.innerText()).trim(), 'the button says what it adds').toMatch(/^(Add|New) /);
    const box = await add.boundingBox();
    if (!box) throw new Error('no button that adds on the page');
    expect(box.width, 'as wide as the page').toBeGreaterThanOrEqual(WIDTH - 2 * 16 - 1);
    expect(box.height, '48px tall at least').toBeGreaterThanOrEqual(48);
    expect(box.x + box.width, 'inside the phone').toBeLessThanOrEqual(WIDTH);
    const tabBar = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.height = 'var(--tab-bar)';
      document.body.append(probe);
      const h = probe.getBoundingClientRect().height;
      probe.remove();
      return h;
    });
    expect(tabBar, 'the bottom tabs are on, as on a phone').toBeGreaterThan(0);
    expect(box.y + box.height, 'above the bottom tabs').toBeLessThanOrEqual(HEIGHT - tabBar);

    // The list runs past the screen (review of #1143: on every page, so the check below really scrolls); scrolled to the end, the
    // last thing in the page ends above the bar.
    expect(await page.evaluate(() => document.documentElement.scrollHeight), 'the page runs past the screen').toBeGreaterThan(HEIGHT);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(200);
    const lastBottom = await page.evaluate(() => {
      const main = document.querySelector('main') as HTMLElement;
      const rows = [...main.querySelectorAll<HTMLElement>('.list-row, .link-row, .fold-row, .rt-card, .empty-state')].filter((e) => e.getBoundingClientRect().height > 0);
      return Math.max(...rows.map((e) => e.getBoundingClientRect().bottom));
    });
    expect(await page.evaluate(() => window.scrollY), 'it scrolled').toBeGreaterThan(0);
    const barTop = (await page.locator('.action-bar').boundingBox())?.y ?? 0;
    expect(lastBottom, 'the last row ends above the bar').toBeLessThanOrEqual(barTop);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    await page.close();
  });
});
