import type { Page } from 'playwright';
import { expect } from 'vitest';
import { openLayout, settle } from './open';
import { GAP, TAP, apart, boxes, measureDays } from './period-picker-checks';

// The checks of the shop Home's RangePicker on a phone (issue #988), shared by home-range.layout.test.ts (Chromium) and
// home-range.webkit.layout.test.ts (WebKit with the iPhone 13 descriptor), so both engines measure the same things. The owner
// saw, on an iPhone, From and To side by side and the empty To over From; here Choose days must open the one days sheet with
// From above To, each the full width of the sheet, 48px tall and 8px apart, an empty To included.

/** Each field: the full width of the sheet's body, inside the screen, and To wholly under From. */
function stacked(what: string, width: number, days: Awaited<ReturnType<typeof measureDays>>) {
  const { from, to, room } = days;
  expect(to.y, `${what}: To stands under From`).toBeGreaterThanOrEqual(from.y + from.height + GAP);
  for (const [name, f] of [['From', from], ['To', to]] as const) {
    expect(f.x, `${what}: ${name} left`).toBeGreaterThanOrEqual(0);
    expect(f.x + f.width, `${what}: ${name} right`).toBeLessThanOrEqual(width);
    expect(Math.abs(f.width - room), `${what}: ${name} full width`).toBeLessThanOrEqual(1);
    expect(f.height, `${what}: ${name} height`).toBeGreaterThanOrEqual(TAP);
  }
}

/** At a phone `width`: the chips inside the screen, then Choose days opens the sheet, both fields on today (issue #1249), then
    From filled and To emptied, as on the owner's phone. `drawn` runs once the page has drawn, before anything is measured. */
export async function checkHome(page: Page, width: number, drawn?: (page: Page) => Promise<void>) {
  await openLayout(page, 'layout/home-range.html', page.locator('.rc-picker'));
  await page.getByText('Last 30 days').first().waitFor();
  await drawn?.(page);
  await settle(page.locator('main'));
  const chips = await boxes(page, '.rc-chips .rc-chip');
  expect(chips).toHaveLength(7);
  for (const [i, c] of chips.entries()) {
    expect(c.x, `chip ${i} left`).toBeGreaterThanOrEqual(0);
    expect(c.x + c.width, `chip ${i} right`).toBeLessThanOrEqual(width);
  }
  expect(await page.locator('.rc-picker input[type="date"]').count(), 'no date field of its own').toBe(0);

  await page.getByRole('button', { name: 'Choose days' }).click();
  const sheet = page.getByRole('dialog', { name: 'Choose the days' });
  await sheet.waitFor();
  stacked('both on today', width, await measureDays(page));

  // From chosen, To emptied: the empty field must keep its full box and stay clear of From.
  await sheet.getByLabel('From', { exact: true }).fill('2026-11-01');
  await sheet.getByLabel('To', { exact: true }).fill('');
  expect(await sheet.getByLabel('To', { exact: true }).inputValue(), 'To is empty').toBe('');
  const empty = await measureDays(page);
  stacked('To empty', width, empty);
  expect(apart(empty.from, empty.to), 'the empty To clear of From').toBeGreaterThanOrEqual(GAP);

  const actions = await boxes(page, '.sheet-actions button');
  for (const [i, b] of actions.entries()) {
    expect(b.height, `sheet button ${i}`).toBeGreaterThanOrEqual(TAP);
    expect(b.x + b.width, `sheet button ${i} right`).toBeLessThanOrEqual(width);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width with the sheet').toBeLessThanOrEqual(width);
  // The iOS rules are plain rules since #988, so every engine measures them.
  for (const field of await page.locator('.sheet-body input[type="date"]').all()) {
    const style = await field.evaluate((el) => { const s = getComputedStyle(el); return { appearance: s.appearance, display: s.display, sizing: s.boxSizing }; });
    expect(style, 'the shared date field style').toEqual({ appearance: 'none', display: 'block', sizing: 'border-box' });
  }
}
