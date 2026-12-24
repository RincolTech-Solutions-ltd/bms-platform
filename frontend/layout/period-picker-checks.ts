import type { Page } from 'playwright';
import { expect } from 'vitest';
import { openLayout, settle } from './open';

// The checks of the one PeriodPicker on a phone (issue #971), shared by period-picker.layout.test.ts (Chromium) and
// period-picker.webkit.layout.test.ts (WebKit with the iPhone 13 descriptor, opt in), so both engines measure the same things.

export const TAP = 48;
export const GAP = 8;
export type Box = { x: number; y: number; width: number; height: number };

export async function boxes(page: Page, selector: string): Promise<Box[]> {
  return page.locator(selector).evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }));
}

/** The clear space between two boxes: across when they share a row, down when one stands under the other. */
export function apart(a: Box, b: Box): number {
  return Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width), b.y - (a.y + a.height), a.y - (b.y + b.height));
}

/** The four periods: 48 by 48px, 8px apart, inside the screen, and the page never scrolls sideways. */
export async function checkPeriods(page: Page, width: number, what: string) {
  const periods = await boxes(page, '.period-picker .segmented > button');
  expect(periods, what).toHaveLength(4);
  for (const [i, b] of periods.entries()) {
    expect(b.width, `${what}: period ${i} width`).toBeGreaterThanOrEqual(TAP);
    expect(b.height, `${what}: period ${i} height`).toBeGreaterThanOrEqual(TAP);
    expect(b.x, `${what}: period ${i} left`).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width, `${what}: period ${i} right`).toBeLessThanOrEqual(width);
    for (const other of periods.slice(i + 1)) expect(apart(b, other), `${what}: period ${i} gap`).toBeGreaterThanOrEqual(GAP);
  }
  // No period's words are cut off or spill out of it.
  const clipped = await page.locator('.period-picker .segmented > button').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));
  expect(clipped, `${what}: cut off`).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `${what}: page width`).toBeLessThanOrEqual(width);
}

/** Opens Choose the days from Custom and gives From, To, the sheet and the width inside the sheet body's padding. */
export async function openSheet(page: Page) {
  await page.locator('.period-picker .segmented > button', { hasText: 'Custom' }).click();
  return measureDays(page);
}

/** The open Choose the days sheet, the one DaysSheet (issue #988) whichever picker opened it: From, To, the panel and the room
    inside the sheet body's padding, with From and To 8px or more apart, 48px tall and inside the panel. */
export async function measureDays(page: Page) {
  await page.locator('.sheet-actions button').last().waitFor();
  await settle(page.locator('.sheet-panel'));
  const [panel] = await boxes(page, '.sheet-panel');
  // The client width leaves out a scrollbar, so a scrolling body still measures its fields against the room they have.
  const inner = await page.locator('.sheet-body').evaluate((el) => {
    const s = getComputedStyle(el);
    return { room: el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight), scroll: el.scrollWidth, client: el.clientWidth };
  });
  expect(inner.scroll, 'the sheet scrolls sideways').toBeLessThanOrEqual(inner.client);
  const fields = await boxes(page, '.sheet-body input[type="date"]');
  expect(fields).toHaveLength(2);
  const [from, to] = fields as [Box, Box];
  expect(apart(from, to), 'From to To').toBeGreaterThanOrEqual(GAP);
  for (const [name, f] of [['From', from], ['To', to]] as const) {
    expect(f.x, `${name} left`).toBeGreaterThanOrEqual(panel!.x);
    expect(f.x + f.width, `${name} right`).toBeLessThanOrEqual(panel!.x + panel!.width);
    expect(f.height, `${name} height`).toBeGreaterThanOrEqual(TAP);
  }
  return { from, to, room: inner.room };
}

/** At a phone `width`, alone on the page: the periods, then the sheet with From above To, each the full width, its buttons 48px
    and 8px apart, and no sideways scroll with it open. `drawn` runs once the page has drawn, before anything is measured. */
export async function checkPhone(page: Page, width: number, drawn?: (page: Page) => Promise<void>) {
  await openLayout(page, 'layout/period-picker.html', page.locator('.period-picker'));
  await drawn?.(page);
  await settle(page.locator('main'));
  await checkPeriods(page, width, 'alone');
  const { from, to, room } = await openSheet(page);
  expect(to.y, 'To stands under From').toBeGreaterThanOrEqual(from.y + from.height);
  for (const [name, f] of [['From', from], ['To', to]] as const) {
    expect(f.x + f.width, `${name} right`).toBeLessThanOrEqual(width);
    // Full width: the field fills the sheet's body inside its padding.
    expect(Math.abs(f.width - room), `${name} full width`).toBeLessThanOrEqual(1);
  }
  // Issue #1249: opening the sheet focuses no date field (iOS would open its calendar over the sheet), and the quick choices
  // are 48px targets 8px apart inside the screen.
  expect(await page.evaluate(() => document.activeElement?.matches('input[type="date"]') ?? false), 'a date field took the focus').toBe(false);
  expect(await page.evaluate(() => document.activeElement?.textContent), 'the first focus').toBe('Today');
  const quick = await boxes(page, '.days-quick > button');
  expect(quick).toHaveLength(6);
  for (const [i, b] of quick.entries()) {
    expect(b.height, `quick choice ${i} height`).toBeGreaterThanOrEqual(TAP);
    expect(b.x + b.width, `quick choice ${i} right`).toBeLessThanOrEqual(width);
    for (const other of quick.slice(i + 1)) expect(apart(b, other), `quick choice ${i} gap`).toBeGreaterThanOrEqual(GAP);
  }
  // Each field's label stands above its box, which reads the day in words.
  const labels = await boxes(page, '.sheet-body .date-field-head label');
  expect(labels[0]!.y + labels[0]!.height, 'From label above its box').toBeLessThanOrEqual(from.y + 1);
  expect(labels[1]!.y + labels[1]!.height, 'To label above its box').toBeLessThanOrEqual(to.y + 1);
  expect(await page.locator('.sheet-body .date-face-text').first().textContent(), 'the day in words').toMatch(/^\d{1,2} [A-Z][a-z]{2} \d{4}$/);
  const actions = await boxes(page, '.sheet-actions button');
  for (const [i, b] of actions.entries()) {
    expect(b.height, `sheet button ${i}`).toBeGreaterThanOrEqual(TAP);
    expect(b.x + b.width, `sheet button ${i} right`).toBeLessThanOrEqual(width);
    for (const other of actions.slice(i + 1)) expect(apart(b, other), `sheet button ${i} gap`).toBeGreaterThanOrEqual(GAP);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width with the sheet').toBeLessThanOrEqual(width);
}

/**
 * Cash summary on a phone (issue #1410): the days are one button in the page's head, whose choices are the rows of the one-tap picker,
 * with From and To behind More choices. The same rule: every target at least 48px, the buttons 8px apart, all inside the screen. The
 * rows of one list touch, as in every list (buttons.layout.test.ts), so for them it is that none lies over another.
 */
export async function checkPeriodButton(page: Page, width: number, what: string) {
  const inside = (all: Box[], name: string) => {
    for (const [i, b] of all.entries()) {
      expect(b.width, `${what}: ${name} ${i} width`).toBeGreaterThanOrEqual(TAP);
      expect(b.height, `${what}: ${name} ${i} height`).toBeGreaterThanOrEqual(TAP);
      expect(b.x, `${what}: ${name} ${i} left`).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width, `${what}: ${name} ${i} right`).toBeLessThanOrEqual(width);
    }
  };
  const clipped = (selector: string) => page.locator(selector).evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));
  const head = await boxes(page, '.page-title button');
  expect(head.length, `${what}: the head's buttons`).toBeGreaterThan(0);
  inside(head, 'button');
  for (const [i, b] of head.entries()) for (const other of head.slice(i + 1)) expect(apart(b, other), `${what}: button ${i} gap`).toBeGreaterThanOrEqual(GAP);
  expect(await clipped('.page-title button'), `${what}: cut off`).toEqual([]);

  await page.locator('.rh-days').click();
  await page.locator('.sheet-body .pick-row').last().waitFor();
  await settle(page.locator('.sheet-panel'));
  // Eight choices and More choices, each a row across the sheet.
  const rows = await boxes(page, '.sheet-body .pick-row');
  expect(rows, `${what}: the choices`).toHaveLength(9);
  inside(rows, 'choice');
  const [panel] = await boxes(page, '.sheet-panel');
  for (const [i, b] of rows.entries()) {
    expect(Math.abs(b.width - panel!.width), `${what}: choice ${i} across the sheet`).toBeLessThanOrEqual(2);
    for (const other of rows.slice(i + 1)) expect(apart(b, other), `${what}: choice ${i} clear of the next`).toBeGreaterThanOrEqual(-0.5);
  }
  expect(await clipped('.sheet-body .pick-row'), `${what}: a choice cut off`).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `${what}: page width`).toBeLessThanOrEqual(width);

  // The two dates of any other days, in the one days sheet.
  await page.locator('.sheet-body .pick-more').click();
  await page.locator('.pick-more').waitFor({ state: 'detached' });
  await page.locator('.sheet-body input[type="date"]').first().waitFor();
  return measureDays(page);
}

export const HOSTS = ['cash', 'expenses', 'analytics', 'nowrap', 'grid'];

/** At a phone `width`, in `host`: the periods, or on Cash summary the one button that has their place; in a block host the picker takes the full line inside main's padding, and on the
    real screens the sheet keeps From above To, full width and 48px; in the nowrap row and the grid track what stands beside it
    stays inside the screen. */
export async function checkHost(page: Page, width: number, host: string, drawn?: (page: Page) => Promise<void>) {
  if (host === 'cash') {
    await openLayout(page, 'layout/period-picker.html?host=cash', page.locator('.rh-days'));
    await drawn?.(page);
    await settle(page.locator('main'));
    const sheet = await checkPeriodButton(page, width, host);
    expect(sheet.to.y, `${host}: To stands under From`).toBeGreaterThanOrEqual(sheet.from.y + sheet.from.height);
    for (const f of [sheet.from, sheet.to]) expect(Math.abs(f.width - sheet.room), `${host}: field full width`).toBeLessThanOrEqual(1);
    return;
  }
  await openLayout(page, `layout/period-picker.html?host=${host}`, page.locator('.period-picker'));
  await drawn?.(page);
  await settle(page.locator('main'));
  await checkPeriods(page, width, host);
  const [picker] = await boxes(page, '.period-picker');
  const room = await page.locator('main').evaluate((el) => {
    const s = getComputedStyle(el);
    return el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
  });
  if (host === 'nowrap' || host === 'grid') {
    const [beside] = await boxes(page, host === 'nowrap' ? 'main select' : 'main span');
    expect(beside!.x + beside!.width, `${host}: beside the picker inside the screen`).toBeLessThanOrEqual(width);
    expect(beside!.width, `${host}: beside the picker keeps a width`).toBeGreaterThan(0);
    expect(apart(picker!, beside!), `${host}: picker to its neighbour`).toBeGreaterThanOrEqual(GAP);
  } else {
    expect(Math.abs(picker!.width - room), `${host}: picker width`).toBeLessThanOrEqual(1);
    // A screen's own styles must not change the sheet: openSheet checks From and To inside it, 8px apart and 48px tall.
    const sheet = await openSheet(page);
    expect(sheet.to.y, `${host}: To stands under From`).toBeGreaterThanOrEqual(sheet.from.y + sheet.from.height);
    for (const f of [sheet.from, sheet.to]) expect(Math.abs(f.width - sheet.room), `${host}: field full width`).toBeLessThanOrEqual(1);
  }
}
