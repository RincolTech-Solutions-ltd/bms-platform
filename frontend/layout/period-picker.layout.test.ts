import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';
import { GAP, HOSTS, TAP, apart, boxes, checkHost, checkPeriods, checkPhone, openSheet } from './period-picker-checks';

// The one PeriodPicker on a phone (issue #971), in Chromium at 360, 390 and 412 wide: the four periods (Today, This week, This
// month, Custom) are 48 by 48px targets 8px apart inside the page, and the Choose the days sheet stacks From and To one under the
// other, each the full width of the sheet, 8px or more apart, with nothing past the sheet's edge or the screen's. Every screen
// with a date range draws this one component, so this holds for all of them; the periods are measured alone, on the real Cash
// summary and Expenses report screens, in the Sales analysis wrapper, and as an item of a nowrap flex row and an auto grid track,
// with no period's words cut off; the nowrap row has a 160px select beside the picker and nothing may pass the screen. From
// 720px the periods share one row and the sheet is a dialog, From still above To inside it. The page is layout/period-picker.html.
// The checks live in period-picker-checks.ts; period-picker.webkit.layout.test.ts runs the phone ones in WebKit (opt in).

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const phone = (width: number) => ({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });

describe.each([360, 390, 412])('the period picker at %ipx (#971)', (width) => {
  it('keeps the periods 48px and 8px apart, and stacks From and To inside the sheet', async () => {
    const page = await browser.newPage(phone(width));
    await checkPhone(page, width);
    await page.close();
  });

  it.each(HOSTS)('keeps the periods 48px and 8px apart in the %s host', async (host) => {
    const page = await browser.newPage(phone(width));
    await checkHost(page, width, host);
    await page.close();
  });
});

describe.each([720, 1024])('the period picker at %ipx, from where the periods share a row (#971)', (width) => {
  it('puts the periods on one row and From above To, 8px apart, inside the dialog', async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await openLayout(page, 'layout/period-picker.html', page.locator('.period-picker'));
    await settle(page.locator('main'));
    await checkPeriods(page, width, `${width}px`);
    const tops = new Set((await boxes(page, '.period-picker .segmented > button')).map((b) => Math.round(b.y)));
    expect(tops.size, 'one row of periods').toBe(1);
    // openSheet checks From and To are 8px or more apart, 48px tall and inside the dialog.
    const { from, to, room } = await openSheet(page);
    expect(to.y, 'To stands under From').toBeGreaterThanOrEqual(from.y + from.height);
    for (const [name, f] of [['From', from], ['To', to]] as const) expect(Math.abs(f.width - room), `${name} full width`).toBeLessThanOrEqual(1);
    // The dialog's buttons: 48px tall and 8px apart, as on a phone.
    const actions = await boxes(page, '.sheet-actions button');
    expect(actions.length, 'sheet buttons').toBeGreaterThan(0);
    for (const [i, b] of actions.entries()) {
      expect(b.height, `sheet button ${i}`).toBeGreaterThanOrEqual(TAP);
      for (const other of actions.slice(i + 1)) expect(apart(b, other), `sheet button ${i} gap`).toBeGreaterThanOrEqual(GAP);
    }
    await page.close();
  });
});

describe('the period picker just under 720px (#971, #1159)', () => {
  it('keeps the periods on one row at 719px', async () => {
    const page = await browser.newPage({ viewport: { width: 719, height: 800 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/period-picker.html', page.locator('.period-picker'));
    await settle(page.locator('main'));
    await checkPeriods(page, 719, '719px');
    const tops = new Set((await boxes(page, '.period-picker .segmented > button')).map((b) => Math.round(b.y)));
    expect(tops.size, 'one row of periods (issue #1159)').toBe(1);
    await page.close();
  });
});
