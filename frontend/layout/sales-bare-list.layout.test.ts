import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// All sales as a bare AppSheet list (issue #1060) in a real browser, on a small phone 360 wide and 640 high: the list is
// the first thing on the screen, so its first row (All) and the first shop are visible without scrolling, the filters
// stay behind the closed Filter sheet, and each row is the catalogue's ListRow (issue #1062): the name on the left, the
// count in small grey text under it and ONE amount on the right, at least 56px, the page never scrolling sideways. Down at
// the items of a day, an item with a 60 character name shows the whole name and its amount without overlap, with the All
// row visible without scrolling. The page is layout/sales-bare-list.html.

let browser: Browser;

/** The staff top bar and the bottom tab bar of a real phone, together, which the fixture does not draw. */
const CHROME = 120;

/** The item of 60 characters the fixture lists first under the day's category (issue #1062). */
const LONG_ITEM = 'Test twin and earth copper cable 2.5mm, grey, 100 metre roll';

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(width: number, height: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await openLayout(page, 'layout/sales-bare-list.html', page.locator('.rt-drill-list .list-row').first());
  await settle(page.locator('.rt-drill-list'));
  return page;
}

// JUSTIFICATION-A3: the layout test issue #1873 asks for; a test only, on the fixture that already draws All sales on a phone.
// Issue #1873: By day and By shop in one row, in the same place on the steps and on the days, at 360px and with large text, and never a
// third row of controls above the sales.
describe.each([[360, '100%'], [360, '200%']])('the switch on a phone %ipx wide, text at %s (#1873)', (width, text) => {
  it('stands in one row in the same place on both views, inside the phone', async () => {
    const page = await open(width, 640);
    await page.addStyleTag({ content: `html { font-size: ${text}; }` });
    const place = async () => page.locator('.report-by').evaluate((row) => {
      const box = row.getBoundingClientRect();
      const options = [...row.querySelectorAll('[role="radio"]')].map((o) => o.getBoundingClientRect());
      return { top: box.top, right: box.right, oneRow: options.every((o) => Math.abs(o.top - options[0]!.top) < 1), options: options.length };
    });
    const steps = await place();
    expect(steps.options, 'two words').toBe(2);
    expect(steps.oneRow, 'side by side').toBe(true);
    expect(steps.right, 'inside the phone').toBeLessThanOrEqual(width);
    await page.getByRole('radio', { name: 'By day' }).click();
    await page.locator('.key-figure').waitFor();
    const days = await place();
    expect(Math.abs(days.top - steps.top), 'the way back is where the way in was').toBeLessThanOrEqual(1);
    expect(days.oneRow).toBe(true);
    // Above the sales: the title's row (days, Filter) and the switch, nothing more.
    const rows = await page.evaluate(() => {
      const first = document.querySelector('.key-figure')?.getBoundingClientRect().top ?? 0;
      const tops = [...document.querySelectorAll('button, [role="radio"]')].map((b) => b.getBoundingClientRect()).filter((b) => b.height > 0 && b.bottom <= first).map((b) => Math.round(b.top / 8));
      return new Set(tops).size;
    });
    expect(rows, 'two rows of controls at most above the sales').toBeLessThanOrEqual(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the page never scrolls sideways').toBeLessThanOrEqual(width);
    await page.close();
  });
});

describe.each([[360, 640], [412, 732]])('All sales on a phone %ipx wide and %ipx high (#1060)', (width, height) => {
  it('shows the first row without scrolling, with the filters closed', async () => {
    const page = await open(width, height);
    expect(await page.evaluate(() => window.scrollY), 'nothing scrolled').toBe(0);
    // On a phone the filters are in the sheet of the Filter button (issue #1410).
    expect(await page.getByRole('button', { name: 'Filter', exact: true }).isVisible(), 'the Filter button').toBe(true);
    expect(await page.locator('#sales-buyer').count(), 'the buyer search waits behind Filter').toBe(0);
    const rows = page.locator('.rt-drill-list .list-row');
    const first = await rows.first().boundingBox();
    const second = await rows.nth(1).boundingBox();
    expect(await rows.first().innerText()).toMatch(/^All/);
    expect(first, 'the All row is drawn').not.toBeNull();
    // The fixture draws the page without the staff top bar and the bottom tab bar, which take about 120px of a real
    // phone between them (review of #1060): the rows must fit in what is left.
    const room = height - CHROME;
    expect((first?.y ?? height) + (first?.height ?? 0), 'the All row is inside the screen, under the bars').toBeLessThanOrEqual(room);
    expect((second?.y ?? height) + (second?.height ?? 0), 'the first shop is inside the screen, under the bars').toBeLessThanOrEqual(room);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the page never scrolls sideways').toBeLessThanOrEqual(width);
    await page.close();
  });

  it('draws each row as the name, the count in small grey text under it and one amount on the right, 56px high', async () => {
    const page = await open(width, height);
    const rows = await page.locator('.rt-drill-list .list-row').evaluateAll((els) =>
      els.map((el) => {
        const box = el.getBoundingClientRect();
        const title = el.querySelector('.list-row-title')?.getBoundingClientRect();
        const meta = el.querySelector<HTMLElement>('.list-row-meta');
        const totals = el.querySelectorAll<HTMLElement>('.list-row-amount');
        const total = totals[0]?.getBoundingClientRect();
        return {
          height: box.height, right: box.right, amounts: totals.length, text: el.textContent ?? '',
          metaBelowTitle: meta && title ? meta.getBoundingClientRect().top >= title.bottom - 1 : false,
          metaSmall: meta ? parseFloat(getComputedStyle(meta).fontSize) < parseFloat(getComputedStyle(el).fontSize) : false,
          totalRight: total && title ? total.left >= title.left : false,
          totalInside: total ? total.right <= box.right + 0.5 : false,
        };
      }),
    );
    expect(rows.length, 'All and the three shops').toBe(4);
    for (const r of rows) {
      expect(r.height, 'at least 56px, as the catalogue').toBeGreaterThanOrEqual(56);
      expect(r.right, 'inside the phone').toBeLessThanOrEqual(width);
      expect(r.amounts, 'one amount per row').toBe(1);
      expect(r.metaBelowTitle, 'the count sits under the name').toBe(true);
      expect(r.metaSmall, 'the count is in small text').toBe(true);
      expect(r.totalRight, 'the amount is on the right').toBe(true);
      expect(r.totalInside, 'the amount stays inside the row').toBe(true);
      expect(r.text, 'no sentence of figures').not.toContain('profit');
    }
    await page.close();
  });

  it('shows a 60 character item name whole beside its amount at the items of a day, All first without scrolling (#1062)', async () => {
    const page = await open(width, height);
    // Down the chain as the owner taps it: a shop, the year, the month, the salesperson, the day, the category.
    for (const name of [/^Test Shop North /, /^2026 /, /^October 2026 /, /^Test Seller One /, /^[A-Z][a-z]+ 19 Oct /, /^Test Cables and wires /]) {
      await page.locator('.rt-drill-list .list-row', { hasText: name }).first().click();
    }
    const long = page.locator('.rt-drill-list .list-row', { hasText: LONG_ITEM });
    await long.waitFor();
    await settle(page.locator('.rt-drill-list'));
    expect(await page.evaluate(() => window.scrollY), 'nothing scrolled').toBe(0);
    const rows = page.locator('.rt-drill-list .list-row');
    expect(await rows.first().locator('.list-row-title').innerText(), 'All first').toBe('All');
    const all = await rows.first().boundingBox();
    expect((all?.y ?? height) + (all?.height ?? 0), `the All row is inside the screen, under the bars (top ${all?.y}, height ${all?.height})`).toBeLessThanOrEqual(height - CHROME);
    const row = await long.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const title = el.querySelector<HTMLElement>('.list-row-title') as HTMLElement;
      const amount = el.querySelector<HTMLElement>('.list-row-amount') as HTMLElement;
      const t = title.getBoundingClientRect();
      const a = amount.getBoundingClientRect();
      return {
        height: box.height, left: box.left, right: box.right, text: title.innerText,
        clipped: title.scrollWidth > title.clientWidth + 1 || title.scrollHeight > title.clientHeight + 1 || getComputedStyle(title).textOverflow === 'ellipsis',
        titleInside: t.left >= box.left - 0.5 && t.right <= box.right + 0.5 && t.top >= box.top - 0.5 && t.bottom <= box.bottom + 0.5,
        overlap: !(t.right <= a.left + 0.5 || a.right <= t.left + 0.5 || t.bottom <= a.top + 0.5 || a.bottom <= t.top + 0.5),
        amountInside: a.right <= box.right + 0.5 && a.left >= box.left - 0.5,
        amountText: amount.innerText, amounts: el.querySelectorAll('.list-row-amount').length,
      };
    });
    expect(row.text.replace(/\s+/g, ' '), 'the whole name, never cut').toBe(LONG_ITEM);
    expect(row.clipped, 'the name is neither clipped nor ellipsed').toBe(false);
    expect(row.titleInside, 'the name stays inside its row').toBe(true);
    expect(row.overlap, 'the name and the amount never overlap').toBe(false);
    expect(row.amountInside, 'the amount stays inside the row').toBe(true);
    expect(row.amounts, 'one amount').toBe(1);
    expect(row.amountText).toMatch(/987,649,321/);
    expect(row.height, 'at least 56px').toBeGreaterThanOrEqual(56);
    expect(row.left, 'inside the phone').toBeGreaterThanOrEqual(0);
    expect(row.right, 'inside the phone').toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the page never scrolls sideways').toBeLessThanOrEqual(width);
    await page.close();
  });
});
