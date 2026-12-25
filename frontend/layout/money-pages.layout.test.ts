import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// Issue #1142 (ADR-169, docs/ui-rules.md rule 49) on a phone 412 wide: a money list or report page is only the list. Nothing sits
// between the page title and the period picker; the round + is at least 48 by 48, at the bottom right above the bottom tabs; and
// scrolled to the end the page's last row stays clear of it, so the + never hides a row. The page is layout/money-pages.html.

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
  it('starts with the period, floats the + above the tabs and never hides the last row under it', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/money-pages.html?page=${name}`, page.locator('.add-fab'));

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

    const fab = page.locator('.add-fab');
    expect(await fab.getAttribute('aria-label'), 'the + is named for a screen reader').toMatch(/^(Add|New) /);
    const box = await fab.boundingBox();
    if (!box) throw new Error('no + on the page');
    expect(box.width, '48px wide at least').toBeGreaterThanOrEqual(48);
    expect(box.height, '48px tall at least').toBeGreaterThanOrEqual(48);
    expect(box.x + box.width, 'inside the phone, at the right').toBeLessThanOrEqual(WIDTH);
    expect(box.x, 'at the right').toBeGreaterThan(WIDTH / 2);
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
    // last thing in the page ends above the +.
    expect(await page.evaluate(() => document.documentElement.scrollHeight), 'the page runs past the screen').toBeGreaterThan(HEIGHT);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(200);
    const lastBottom = await page.evaluate(() => {
      const main = document.querySelector('main') as HTMLElement;
      const rows = [...main.querySelectorAll<HTMLElement>('.list-row, .link-row, .rt-card, .empty-state')].filter((e) => e.getBoundingClientRect().height > 0);
      return Math.max(...rows.map((e) => e.getBoundingClientRect().bottom));
    });
    expect(await page.evaluate(() => window.scrollY), 'it scrolled').toBeGreaterThan(0);
    const fabTop = (await fab.boundingBox())?.y ?? 0;
    expect(lastBottom, 'the last row ends above the +').toBeLessThanOrEqual(fabTop);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    await page.close();
  });
});
