import type { Page } from 'playwright';
import { expect } from 'vitest';
import { openLayout, settle } from './open';

// The checks of the one days button (issues #971 and #1507, ADR-230), shared by period-picker.layout.test.ts (Chromium) and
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

/** The title's row: every button 48px, whole, 8px from the next and inside the screen, none over the title, and no sideways scroll. */
export async function checkHead(page: Page, width: number, what: string) {
  const head = await boxes(page, '.page-title button');
  expect(head.length, `${what}: the head's buttons`).toBeGreaterThan(0);
  // The words of the title, not its box, which fills the row.
  const title = await page.locator('.page-title > h1').evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  for (const [i, b] of head.entries()) {
    expect(b.width, `${what}: button ${i} width`).toBeGreaterThanOrEqual(TAP);
    expect(b.height, `${what}: button ${i} height`).toBeGreaterThanOrEqual(TAP);
    expect(b.x, `${what}: button ${i} left`).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width, `${what}: button ${i} right`).toBeLessThanOrEqual(width);
    expect(apart(b, title), `${what}: button ${i} clear of the title`).toBeGreaterThanOrEqual(0);
    for (const other of head.slice(i + 1)) expect(apart(b, other), `${what}: button ${i} gap`).toBeGreaterThanOrEqual(GAP);
  }
  const clipped = await page.locator('.page-title button').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));
  expect(clipped, `${what}: cut off`).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `${what}: page width`).toBeLessThanOrEqual(width);
}

/** The choices of the days button: on a phone each a row across the sheet, whole and none over another; then More choices opens the two dates. */
export async function openDates(page: Page, what: string, choices: number) {
  await page.locator('.rh-days').click();
  await page.locator('.sheet-body .pick-row').last().waitFor();
  await settle(page.locator('.sheet-panel'));
  const rows = await boxes(page, '.sheet-body .pick-row');
  expect(rows, `${what}: the choices`).toHaveLength(choices + 1);
  const [panel] = await boxes(page, '.sheet-panel');
  for (const [i, b] of rows.entries()) {
    expect(b.height, `${what}: choice ${i} height`).toBeGreaterThanOrEqual(TAP);
    expect(Math.abs(b.width - panel!.width), `${what}: choice ${i} across the sheet`).toBeLessThanOrEqual(2);
    for (const other of rows.slice(i + 1)) expect(apart(b, other), `${what}: choice ${i} clear of the next`).toBeGreaterThanOrEqual(-0.5);
  }
  const clipped = await page.locator('.sheet-body .pick-row').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));
  expect(clipped, `${what}: a choice cut off`).toEqual([]);
  await page.locator('.sheet-body .pick-more').click();
  await page.locator('.pick-more').waitFor({ state: 'detached' });
  await page.locator('.sheet-body input[type="date"]').first().waitFor();
  return measureDays(page);
}

/** The two dates: From above To, each the full width of the sheet, its quick choices and buttons 48px and 8px apart, no date field in focus. */
async function checkDates(page: Page, width: number, what: string, { from, to, room }: Awaited<ReturnType<typeof measureDays>>) {
  expect(to.y, `${what}: To stands under From`).toBeGreaterThanOrEqual(from.y + from.height);
  for (const [name, f] of [['From', from], ['To', to]] as const) {
    expect(f.x + f.width, `${what}: ${name} right`).toBeLessThanOrEqual(width);
    // Full width: the field fills the sheet's body inside its padding.
    expect(Math.abs(f.width - room), `${what}: ${name} full width`).toBeLessThanOrEqual(1);
  }
  // Issue #1249: opening the sheet focuses no date field (iOS would open its calendar over the sheet).
  expect(await page.evaluate(() => document.activeElement?.matches('input[type="date"]') ?? false), `${what}: a date field took the focus`).toBe(false);
  const quick = await boxes(page, '.days-quick > button');
  expect(quick, what).toHaveLength(6);
  const actions = await boxes(page, '.sheet-actions button');
  for (const group of [quick, actions]) for (const [i, b] of group.entries()) {
    expect(b.height, `${what}: sheet button ${i} height`).toBeGreaterThanOrEqual(TAP);
    expect(b.x + b.width, `${what}: sheet button ${i} right`).toBeLessThanOrEqual(width);
    for (const other of group.slice(i + 1)) expect(apart(b, other), `${what}: sheet button ${i} gap`).toBeGreaterThanOrEqual(GAP);
  }
  // Each field's label stands above its box, which reads the day in words.
  const labels = await boxes(page, '.sheet-body .date-field-head label');
  expect(labels[0]!.y + labels[0]!.height, `${what}: From label above its box`).toBeLessThanOrEqual(from.y + 1);
  expect(labels[1]!.y + labels[1]!.height, `${what}: To label above its box`).toBeLessThanOrEqual(to.y + 1);
  expect(await page.locator('.sheet-body .date-face-text').first().textContent(), `${what}: the day in words`).toMatch(/^\d{1,2} [A-Z][a-z]{2} \d{4}$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `${what}: page width with the sheet`).toBeLessThanOrEqual(width);
}

export const HOSTS = ['alone', 'cash', 'expenses', 'banking', 'usage'];

/** The days button on one page at one width, its choices and its two dates. `text`: the size of the person's own text, 150 for large. */
export async function checkHost(page: Page, width: number, host: string, text = 100) {
  const what = `${host} at ${width}px${text === 100 ? '' : `, text ${text}%`}`;
  await openLayout(page, `layout/period-picker.html?host=${host}`, page.locator('.page-title .rh-days'));
  if (text !== 100) await page.addStyleTag({ content: `html { font-size: ${text}% !important; }` });
  await settle(page.locator('main'));
  await checkHead(page, width, what);
  // Every day first where the page offers it: alone, and the Expenses report since issue #1614 (its levels can open on every day).
  await checkDates(page, width, what, await openDates(page, what, host === 'alone' || host === 'expenses' ? 9 : 8));
}
