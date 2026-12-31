import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readMadeSoFar } from './made-so-far-checks';
import { openLayout, settle } from './open';

// Issue #1776 (docs/ui-rules.md rule 58): on How my lending is doing the amounts stood higher than their labels, one fell to a line of its own
// beside an empty space, and a row with a "?" was taller than one without. A label with its "?" and its amount share one line and one
// baseline; the amount goes under its label only where the two do not fit. Read on the real page, and on the other pages with such rows.

/** LAYOUT_SHOTS=1 keeps a picture of each, for the reviewer; never committed. */
const SHOTS = process.env.LAYOUT_SHOTS ? 'layout-shots' : null;
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const ORDINARY = 9_282_809;
const LARGE = 999_999_999_999;
const DAY = '2026-12-18';

/** The answers of the page, every amount of them `m`. */
function answers(m: number) {
  const card = (branch_id: string | null, name: string | null) => ({
    branch_id, name, principal_outstanding_minor: m, to_collect_minor: m, interest_expected_minor: m, par30_minor: m, par30_bp: 210,
    active_borrowers: 8, active_loans: 9, collected_this_month_minor: m, arrears_minor: m, arrears_loans: 2,
  });
  const period = (start: string, end: string) => ({
    start, end, interest_minor: m, fees_minor: m, penalties_minor: m, gross_minor: m, recovered_minor: m, written_off_minor: m,
    expenses_minor: m, net_minor: -m, collected_minor: m, disbursed_minor: m, disbursed_loans: 9,
  });
  return {
    cards: { as_of: DAY, currency: 'UGX', together_label: 'all', together: card(null, null), branches: [card('b1', 'Test Branch One'), card('b2', 'Test Branch Two')] },
    periods: { grain: 'year', from: '2025-01-01', to: DAY, currency: 'UGX', rows: [period('2025-01-01', '2025-12-31'), period('2026-01-01', DAY)], total: period('2025-01-01', DAY) },
    statement: { from: '2025-01-01', to: DAY, currency: 'UGX', figures: period('2025-01-01', DAY), expense_kinds: [{ name: 'Transport', amount_minor: m }], arrears_now_minor: m, arrears_now_loans: 6 },
  };
}

async function open(name: string, width: number, minor: number, theme: string): Promise<Page> {
  const phone = width < 720;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone });
  await page.route('**/api/v1/**', (route) => {
    const part = /lending\/performance\/(cards|periods|statement)/.exec(route.request().url())?.[1] as 'cards' | 'periods' | 'statement' | undefined;
    return part ? route.fulfill({ json: answers(minor)[part] }) : route.fulfill({ status: 404, json: { status: 404 } });
  });
  await openLayout(page, `layout/figure-rows.html?page=${name}&minor=${minor}&theme=${theme}`, page.locator(name === 'lending' ? '.lp-line' : 'dl .amount'));
  if (name === 'lending') await page.locator('.lp-card').first().waitFor();
  await settle(page.locator('main'));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/rows-${name}-${width}-${minor}-${theme}.png`, fullPage: true });
  return page;
}

/** In the page: what is wrong with its rows of a label and an amount, and how many it read of each kind. */
function readRows() {
  const wrong: string[] = [];
  let beside = 0;
  let under = 0;
  const around = (node: Node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
  };
  for (const list of document.querySelectorAll('.key-figure-rows, .lp-lines, .pd-lines')) {
    const heights: number[] = [];
    for (const row of list.querySelectorAll<HTMLElement>(':scope > div')) {
      const [dt, dd] = [row.querySelector('dt'), row.querySelector('dd')];
      if (!dt?.firstChild || !dd) continue;
      const name = `${dt.textContent}`;
      const label = around(dt.firstChild);
      // The part that never breaks: the whole answer of a card's row, the amount and its own words of a statement's.
      const piece = row.matches('.key-figure-row') ? around(dd) : around(dd.querySelector('.nowrap, .amount') ?? dd);
      const tip = dt.querySelector('button')?.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      const style = getComputedStyle(row);
      const inner = { left: box.left + parseFloat(style.paddingLeft), right: box.right - parseFloat(style.paddingRight) };
      const room = inner.right - inner.left - label.width - piece.width - (tip ? 48 + 12 : 16);
      const first = around(dd.querySelector('.amount') ?? dd);
      const same = first.top < label.bottom && first.bottom > label.top;
      if (Math.abs(label.left - inner.left) > 1) wrong.push(`${name}: the label is not at the left`);
      if (same) {
        beside += 1;
        // The words are of one size, so their boxes end together where the baselines are one.
        if (Math.abs(first.bottom - label.bottom) > 1) wrong.push(`${name}: the amount is ${Math.round(first.bottom - label.bottom)}px off the baseline`);
        if (row.children.length === 2 && around(dd).height < 30) heights.push(box.height);
      } else {
        under += 1;
        if (room >= 0) wrong.push(`${name}: the amount is under its label with ${Math.round(room)}px to spare`);
        if (first.top < label.bottom) wrong.push(`${name}: the amount is over its label`);
      }
      if (Math.abs(around(dd).right - inner.right) > 1.5 && !dd.querySelector('ul, a')) wrong.push(`${name}: the amount does not end at the right`);
      if (dd.scrollWidth > dd.clientWidth + 1 || around(dd).left < inner.left - 1) wrong.push(`${name}: the amount runs out of its row`);
      if (tip) {
        if (tip.width < 44 || tip.height < 44) wrong.push(`${name}: the "?" is ${tip.width} by ${tip.height}`);
        if (tip.top < box.top - 0.5 || tip.bottom > box.bottom + 0.5) wrong.push(`${name}: the "?" runs out of its row`);
        if (Math.abs((tip.top + tip.bottom) / 2 - (label.top + label.bottom) / 2) > 2) wrong.push(`${name}: the "?" is not on the line of its label`);
      }
    }
    if (heights.length > 1 && Math.max(...heights) - Math.min(...heights) > 1.5) wrong.push(`rows of ${heights.map(Math.round).join(', ')}px in one list`);
  }
  for (const figure of document.querySelectorAll('.lp-card .key-figure')) {
    const at = (s: string) => around(figure.querySelector(s) as Element);
    const [label, covers, value] = [around(figure.querySelector('.key-figure-label')?.firstChild as Node), at('.covers'), at('.key-figure-value')];
    const tip = (figure.querySelector('button') as Element).getBoundingClientRect();
    if (Math.abs(value.left - label.left) > 2) wrong.push('the main amount is not under its label');
    if (covers.top - label.bottom > 6 || value.top - covers.bottom > 12) wrong.push(`an empty space in the main figure: ${Math.round(covers.top - label.bottom)}px, ${Math.round(value.top - covers.bottom)}px`);
    if (Math.abs((tip.top + tip.bottom) / 2 - (label.top + label.bottom) / 2) > 2) wrong.push('the "?" of the main figure is not on the line of its label');
    if (tip.width < 44 || tip.height < 44) wrong.push('the "?" of the main figure is small');
  }
  const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  if (wide > 0) wrong.push(`the page is ${wide}px too wide`);
  return { wrong: [...new Set(wrong)], beside, under };
}

describe.each(['light', 'dark'])('a label and its amount, %s', (theme) => {
  describe.each([320, 360, 390, 412, 800, 1366])('at %i wide', (width) => {
    it.each(['lending', 'profit', 'margins'])('share one line and one baseline (%s)', async (name) => {
      for (const minor of [ORDINARY, LARGE]) {
        const page = await open(name, width, minor, theme);
        const r = await page.evaluate(readRows);
        await page.close();
        expect(r.wrong, `UGX ${minor}`).toEqual([]);
        expect(r.beside + r.under, 'rows read').toBeGreaterThan(4);
        // Ordinary amounts stand beside every label from 390 wide but the two longest of the statement.
        if (minor === ORDINARY && width >= 390) expect(r.under, 'rows with the amount under').toBeLessThanOrEqual(2);
      }
    });
  });
});

// Issues #1778 and #1783: both years of the page end in a loss, the case where the amounts, the arrow and the chart's values met.
describe.each(['light', 'dark'])('Made so far of How my lending is doing, %s', (theme) => {
  it.each([
    [320, ORDINARY, 1], [360, ORDINARY, 1], [390, ORDINARY, 1], [412, ORDINARY, 1],
    [320, LARGE, 1], [360, LARGE, 1], [390, LARGE, 1], [412, LARGE, 1],
    [320, ORDINARY, 1.3], [360, ORDINARY, 1.3], [412, ORDINARY, 1.3], [320, ORDINARY, 2],
    // Twelve digits at twice the size (issue #1795): the amount gives way in size, the page never scrolls sideways.
    [320, LARGE, 2], [360, LARGE, 2],
  ])('has nothing over anything else at %i wide, UGX %i, text %d times as large', async (width, minor, size) => {
    const page = await open('lending', width, minor, theme);
    await page.evaluate((s) => { document.documentElement.style.fontSize = `${s * 100}%`; }, size);
    await settle(page.locator('main'));
    const wrong = await page.evaluate(readMadeSoFar);
    await page.close();
    expect(wrong).toEqual([]);
  });
});
