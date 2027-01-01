import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkEnds } from './amount-checks';
import { onDay, openLayout } from './open';

// The Cash summary drill-down (issue #1164, ADR-168 as amended) on a phone 412 wide: at every level, shop, year, month and day,
// the first row is visible without scrolling, every total (cash in, cash out, expected and the closing cash) stays inside the
// phone in tabular figures, and the day's card does too. Large invented amounts. The page is layout/cash-summary.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 412;
const HEIGHT = 915;

/** The rows of the level on screen: the first row's bottom, and every row, total and word inside the phone. */
async function level(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
  const m = await page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('.rt-drill-list > li > .list-row')];
    const first = rows[0]?.getBoundingClientRect();
    return {
      count: rows.length,
      firstBottom: first ? first.bottom + window.scrollY : Number.POSITIVE_INFINITY,
      scrolled: window.scrollY,
      rights: [...document.querySelectorAll<HTMLElement>('.rt-drill-list .list-row-amount, .rt-drill-list .rt-cash-figs > *, .rt-drill-list .list-row')]
        .map((e) => ({ text: e.textContent ?? '', right: e.getBoundingClientRect().right, left: e.getBoundingClientRect().left })),
      tabular: [...document.querySelectorAll<HTMLElement>('.rt-drill-list .num')].map((e) => getComputedStyle(e).fontVariantNumeric),
      heights: rows.map((r) => r.getBoundingClientRect().height),
    };
  });
  expect(m.count, 'a level with rows').toBeGreaterThan(0);
  expect(m.scrolled, 'nothing scrolled').toBe(0);
  expect(m.firstBottom, 'the first row visible without scrolling').toBeLessThanOrEqual(HEIGHT);
  for (const r of m.rights) {
    expect(r.right, `${r.text} inside the phone`).toBeLessThanOrEqual(WIDTH);
    expect(r.left, `${r.text} inside the phone`).toBeGreaterThanOrEqual(0);
  }
  for (const h of m.heights) expect(h, 'a 56px row').toBeGreaterThanOrEqual(56);
  expect(await page.evaluate(checkEnds), 'amounts that do not end on one line').toEqual([]);
  expect(m.tabular.length, 'money on the rows').toBeGreaterThan(0);
  expect(m.tabular.every((v) => v.includes('tabular-nums')), 'tabular money').toBe(true);
}

/** Taps a row and waits for the breadcrumb to name it. */
async function open(page: Page, row: Locator) {
  const title = (await row.locator('.list-row-title').textContent())?.trim() ?? '';
  await row.click();
  await page.getByRole('navigation', { name: 'Where you are' }).getByText(title, { exact: true }).waitFor();
  await page.waitForTimeout(300);
}

describe('the Cash summary at 412px (issue #1164)', () => {
  it('shows the first row without scrolling and keeps every total inside the phone at every level', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/cash-summary.html', page.locator('.cash-day').first());
    await page.locator('.rh-days').click();
    await page.getByRole('dialog').getByText('Last 7 days', { exact: true }).click();
    await page.locator('.rt-group-trail').first().waitFor();
    await page.locator('.sheet-panel').waitFor({ state: 'detached' });
    // The period picker stays on top, above the drill-down.
    const picker = await page.locator('[data-tour="cash-window"]').boundingBox();
    const days = await page.locator('[data-tour="cash-days"]').boundingBox();
    expect((picker?.y ?? 0) < (days?.y ?? 0), 'the period above the drill-down').toBe(true);

    // The shops, from the top (the first crumb reads All on every list, issue #1162).
    await page.getByRole('navigation', { name: 'Where you are' }).getByRole('button', { name: 'All', exact: true }).click();
    await page.locator('.rt-drill-list .list-row', { hasText: 'Test Branch A' }).waitFor();
    await page.waitForTimeout(300);
    await level(page);
    const shop = (await page.locator('.rt-drill-list .list-row', { hasText: 'Test Branch A' }).textContent()) ?? '';
    for (const word of ['3 days', 'In UGX', 'Out UGX', 'Other changes UGX', 'Expected UGX', 'In the shop']) expect(shop).toContain(word);

    // Down through the shop straight to its days: a week has no year and no month (issue #1837).
    await open(page, page.locator('.rt-drill-list .list-row', { hasText: 'Test Branch A' }));
    await level(page);
    expect(await page.locator('.rt-drill-list .list-row', { hasText: 'Shortfall' }).count(), 'a shortfall said in words on a day').toBeGreaterThan(0);

    // A day opens onto its lines, inside the phone.
    await open(page, page.locator('.rt-drill-list > li > .list-row').filter({ hasNotText: /^All/ }).first());
    const card = page.locator('.cash-day').first();
    expect((await card.boundingBox())?.x ?? -1, 'the card inside the phone').toBeGreaterThanOrEqual(0);
    expect(((await card.boundingBox())?.x ?? 0) + ((await card.boundingBox())?.width ?? WIDTH + 1), 'the card inside the phone').toBeLessThanOrEqual(WIDTH);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    await page.close();
  });

  // Issue #1837: the week of 1 January holds days of two years; beside a nine digit amount each day's name keeps its one line.
  it('keeps the name of a day of last year on one line at 360 wide', async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: HEIGHT }, hasTouch: true, isMobile: true });
    await onDay(page, '2027-01-01');
    await openLayout(page, 'layout/cash-summary.html', page.locator('.cash-day').first());
    await page.locator('.rh-days').click();
    await page.getByRole('dialog').getByText('Last 7 days', { exact: true }).click();
    await page.locator('.rt-group-trail').first().waitFor();
    const names = page.locator('.rt-drill-list .list-row-title');
    expect(await names.allInnerTexts()).toEqual(['All', 'Fri 1 Jan', 'Thu 31 Dec', 'Tue 29 Dec']);
    expect(await names.evaluateAll((all) => all.filter((t) => { const r = document.createRange(); r.selectNodeContents(t); return new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size > 1; }).map((t) => t.textContent)), 'names over two lines').toEqual([]);
    expect(await page.evaluate(checkEnds), 'amounts that do not end on one line').toEqual([]);
    await page.close();
  });
});
