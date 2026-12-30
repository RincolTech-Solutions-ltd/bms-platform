import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkButtons, offenders } from './amount-checks';
import { openLayout, settle } from './open';

// Issue #1774 (docs/ui-rules.md rule 12): on the last step of Renew a loan the main button stood in half the row, and its words, "Take UGX
// 1,300,000 and send the renewal", ran out of it on both sides. Every word of a button is inside it, with an amount of nine digits, on
// the smallest phone and on a laptop, in every shared place where the two buttons of a question stand.

/** LAYOUT_SHOTS=1 keeps a picture of each, for the reviewer; never committed. */
const SHOTS = process.env.LAYOUT_SHOTS ? 'layout-shots' : null;
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const quote = {
  loan_id: 'l1', currency: 'UGX', principal_outstanding_minor: 999_999_999, interest_due_minor: 999_999_999, fees_due_minor: 0, penalties_due_minor: 0,
  interest_first: true, minimum_collect_minor: 999_999_999, suggested_collect_minor: 999_999_999, collect_minor: 999_999_999, principal_moved_minor: 999_999_999,
  carried_minor: 0, term_count: 6, min_term_count: 1, max_term_count: 12, term_unit: 'month', interest_rate_bp: 300, rate_unit: 'per_month', renewal_fee_minor: 0,
  new_due_date: '2027-06-29', new_total_due_minor: 999_999_999,
};

async function open(show: string, width: number, height: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 720, isMobile: width < 720 });
  await page.route('**/renewal-quote*', (route) => route.fulfill({ json: quote }));
  await openLayout(page, `layout/answer-buttons.html?show=${show}`, page.getByRole('heading', { level: 1, includeHidden: true }));
  await settle(show === 'sheet' ? page.getByRole('button', { name: 'Change it' }) : page.locator('body'));
  return page;
}

const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); };

describe.each([[320, 640], [360, 760], [412, 915], [800, 1000], [1366, 768]])('the buttons of a question at %i by %i', (width, height) => {
  it('hold all their words on the last step of Renew a loan', async () => {
    const page = await open('renew', width, height);
    await page.getByLabel(/Collected now/).fill('999999999');
    await page.getByRole('button', { name: 'Check the renewal' }).click();
    const take = page.getByRole('button', { name: 'Take UGX 999,999,999 and send the renewal' });
    await take.waitFor();
    await settle(page.locator('body'));
    await shot(page, `renew-${width}`);
    expect(await page.evaluate(checkButtons)).toEqual([]);
    expect((await offenders(page)).bad).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    const [change, main] = await Promise.all([page.getByRole('button', { name: 'Change it' }).boundingBox(), take.boundingBox()]);
    if (!change || !main) throw new Error('a button is not drawn');
    // On a phone each has the row to itself, the main one last; from 720px they stand side by side, the main one at the right.
    if (width < 720) {
      expect(main.y).toBeGreaterThanOrEqual(change.y + change.height + 8 - 0.5);
      expect(main.width).toBeCloseTo(change.width, 0);
      expect(main.width).toBeGreaterThan(width - 80);
    } else {
      expect(Math.abs(main.y - change.y)).toBeLessThan(1);
      expect(main.x).toBeGreaterThan(change.x + change.width);
    }
    await page.close();
  });

  it.each(['places', 'sheet'])('hold all their words in every shared place (%s)', async (show) => {
    const page = await open(show, width, height);
    await shot(page, `${show}-${width}`);
    expect(await page.evaluate(checkButtons)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await page.close();
  });
});

it('the check finds words that run out of a button', async () => {
  const page = await open('places', 360, 760);
  await page.addStyleTag({ content: '.button-pair .rt-primary { display: inline-flex; width: 60px; max-width: 60px; overflow: hidden; }' });
  expect(await page.evaluate(checkButtons)).toEqual(['cut: Take UGX 999,999,999 and send the renewal']);
  await page.close();
});
