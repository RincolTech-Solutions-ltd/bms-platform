import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Retail and wholesale apart (issue #1817, FR-RET-156, ADR-255) in a real browser, on phones and on a laptop, light and dark: the two rows
// stand near the top of All sales and of Sales analysis, nothing goes past the screen, no figure is cut, each row is a 48px target, and a
// shop that sold nothing at a list has none of it. With LAYOUT_SHOTS=1 it saves the pictures in frontend/layout-shots/sold-as, which is not
// committed.

let browser: Browser;
const SHOTS = process.env.LAYOUT_SHOTS === '1' ? resolve(process.cwd(), 'layout-shots/sold-as') : null;

beforeAll(async () => {
  browser = await chromium.launch();
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

afterAll(async () => {
  await browser?.close();
});

const ROWS = '[aria-label="Sold as"] .list-row';

async function open(width: number, theme: 'light' | 'dark', which: string, ready: string, params = ''): Promise<Page> {
  const phone = width < 600;
  const page = await browser.newPage({ viewport: { width, height: 915 }, colorScheme: theme, deviceScaleFactor: SHOTS ? 2 : 1, hasTouch: phone, isMobile: phone });
  await page.clock.setFixedTime(new Date('2026-12-27T09:00:00Z'));
  await openLayout(page, `layout/sold-as.html?page=${which}&theme=${theme}${params}`, page.locator(ready).first());
  await settle(page.locator(ready).first());
  return page;
}

const shot = async (page: Page, name: string, fullPage = false) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
};

/** Nothing sideways, and no amount of the card cut or on two lines. */
async function fits(page: Page, width: number, scope: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
  const bad = await page.evaluate((s) => [...document.querySelectorAll<HTMLElement>(`${s} .list-row-amount, ${s} .fold-row-value`)]
    .filter((e) => { const r = e.getBoundingClientRect(); const lh = parseFloat(getComputedStyle(e).lineHeight) || 24; return r.right > window.innerWidth + 0.5 || r.height > lh * 1.6; })
    .map((e) => e.textContent), scope);
  expect(bad, 'amounts cut or wrapped').toEqual([]);
}

const CASES = [360, 412, 1366].flatMap((width) => (['light', 'dark'] as const).map((theme) => [width, theme] as const));

describe.each(CASES)('Retail and wholesale apart at %ipx, %s (#1817)', (width, theme) => {
  it('All sales, day by day: the two rows on the first screen, and the small word on the sales', async () => {
    const page = await open(width, theme, 'days', ROWS);
    await shot(page, `days-${width}-${theme}`);
    await shot(page, `days-${width}-${theme}-full`, true);
    await fits(page, width, 'main');
    const boxes = await page.locator(ROWS).evaluateAll((els) => els.map((e) => ({ bottom: e.getBoundingClientRect().bottom, height: e.getBoundingClientRect().height, text: e.textContent ?? '' })));
    expect(boxes.map((b) => b.text)).toEqual([expect.stringMatching(/^Retail/), expect.stringMatching(/^Wholesale/)]);
    for (const b of boxes) {
      expect(b.height).toBeGreaterThanOrEqual(47.5);
      expect(b.bottom, 'on the first screen').toBeLessThanOrEqual(915);
    }
    const sales = await page.locator('.sales-list').innerText();
    expect(sales).toContain('part Wholesale');
    await page.close();
  });

  it('All items, and the items sold at Wholesale after a tap', async () => {
    const page = await open(width, theme, 'items', ROWS);
    await shot(page, `items-${width}-${theme}`);
    await fits(page, width, 'main');
    await page.locator(ROWS).nth(1).click();
    await page.locator('.rt-group-trail').waitFor();
    await settle(page.locator('.key-figure'));
    expect(await page.locator('.key-figure').innerText()).toContain('Wholesale, sold this week');
    expect(await page.locator('[aria-label="All items"] .list-row').count()).toBe(2);
    await shot(page, `wholesale-items-${width}-${theme}`);
    await fits(page, width, 'main');
    await page.close();
  });

  it('Sales analysis: the rows under the totals, each opening to its items', async () => {
    const page = await open(width, theme, 'analysis', ROWS);
    await shot(page, `analysis-${width}-${theme}`);
    await fits(page, width, 'main');
    await page.locator(ROWS).nth(1).click();
    await page.getByText('Showing 2 of 14.').waitFor();
    await settle(page.locator(ROWS).nth(1));
    await shot(page, `analysis-open-${width}-${theme}`, true);
    await fits(page, width, 'main');
    await page.close();
  });
});

it('a shop that sold nothing at a price list has none of it (#1817)', async () => {
  for (const [which, ready] of [['days', '.sales-list .list-row'], ['items', '[aria-label="All items"] .list-row'], ['analysis', '.key-figure']] as const) {
    const page = await open(412, 'light', which, ready, '&plain=1');
    expect(await page.locator('main').innerText(), which).not.toMatch(/Sold as|Wholesale/);
    await shot(page, `plain-${which}-412-light`);
    await page.close();
  }
});
