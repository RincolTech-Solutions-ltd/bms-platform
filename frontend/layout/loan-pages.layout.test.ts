import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { offenders } from './amount-checks';
import { readBalances } from './made-so-far-checks';
import { openLayout, settle } from './open';

// The loan pages and the statements on a phone, in Chromium (issue #1405, FR-UXN-20, docs/ui-rules.md rule 53): no table wider
// than the screen, no day or amount over two lines, the borrower's name first, and Approve and Decline on the first screen. The
// pages of one loan and one member stand under the staff area's own one-row bar and over its tabs (issue #1432).

/** LAYOUT_SHOTS=1 keeps a picture of each page's first screen, for the reviewer; never committed. */
const SHOTS = process.env.LAYOUT_SHOTS ? 'layout-shots' : null;
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(page: string, width: number, height: number, name = '', more = ''): Promise<Page> {
  const p = await browser.newPage({ viewport: { width, height }, hasTouch: width < 720, isMobile: width < 720 });
  await openLayout(p, `layout/loan-pages.html?page=${page}${name && `&name=${encodeURIComponent(name)}`}${more}`, p.getByRole('heading', { level: 1 }));
  if (page === 'decide') await p.getByTestId('already-owes').waitFor();
  await settle(p.locator('body'));
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${page}-${width}${name && '-short-name'}${more.replace(/\W+/g, '-')}.png` });
  return p;
}

/** The visible words that hold a day or an amount and are drawn over more than one line. */
const broken = (p: Page) =>
  p.evaluate(() => {
    const out: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent ?? '';
      if (!(n.parentElement as HTMLElement).checkVisibility()) continue;
      for (const m of text.matchAll(/UGX [\d,]+|\b\d{1,2} [A-Z][a-z]{2} \d{4}\b/g)) {
        const range = document.createRange();
        range.setStart(n, m.index);
        range.setEnd(n, m.index + m[0].length);
        const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
        if (tops.size > 1) out.push(`${m[0]} in ${text.slice(0, 60)}`);
      }
    }
    return out;
  });

const PAGES = ['decide', 'appraise', 'edit', 'application', 'loan', 'member', 'late', 'savings', 'investment', 'certificate', 'credit', 'supplier'];

describe.each([
  [412, 915],
  [360, 760],
])('at %i by %i', (width, height) => {
  it.each(PAGES)('%s: nothing wider than the screen, no day or amount over two lines', async (page) => {
    const p = await open(page, width, height);
    expect(await p.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    const tables = await p.locator('table').evaluateAll((all) =>
      all.filter((t) => t.checkVisibility()).map((t) => ({ table: Math.ceil(t.getBoundingClientRect().width), room: Math.ceil((t.parentElement as HTMLElement).getBoundingClientRect().width) })),
    );
    for (const t of tables) expect(t.table, 'table within its box').toBeLessThanOrEqual(t.room);
    expect(await broken(p)).toEqual([]);
    // The same page with the largest amount in every place (issue #1409, rule 58).
    expect((await offenders(p)).bad).toEqual([]);
    await p.close();
  });

  it.each(['decide', 'appraise', 'edit', 'application', 'loan', 'member'])('%s starts with the name, right under one row that says the branch once', async (page) => {
    const p = await open(page, width, height);
    const h1 = p.getByRole('heading', { level: 1 });
    expect(await h1.textContent()).toBe('Test Borrower With A Rather Long Name 01');
    const box = await h1.boundingBox();
    const bar = await p.locator('.staff-bar').boundingBox();
    console.info(`${page} at ${width}: a bar of ${Math.round(bar?.height ?? 0)}px, the name starts ${Math.round(box?.y ?? 0)}px down`);
    expect(bar?.height).toBeLessThanOrEqual(64);
    // Clear of the bar, and still at the top.
    expect((box?.y ?? 0) - ((bar?.y ?? 0) + (bar?.height ?? 0))).toBeGreaterThanOrEqual(8);
    expect(box?.y ?? 9999).toBeLessThanOrEqual(100);
    expect(await p.locator('.staff-bar .breadcrumbs').count()).toBe(0);
    await p.close();
  });

  // The longest is two late loans, one approved, two written off, only some branches, and the person's own application.
  it.each([['as most are', ''], ['with the longest wording', '&longest=1']])('starts Approve and Decline at most 600px down, side by side, each a 48px target: %s', async (_how, more) => {
    // A name of everyday length; a longer one adds a line, and is still over the choices on the first screen above.
    const p = await open('decide', width, height, 'Test Borrower 01', more);
    const choices = await p.locator('.dc-choices > label').evaluateAll((all) => all.map((e) => e.getBoundingClientRect()).map((r) => ({ y: r.y, height: r.height, x: r.x, right: r.right })));
    console.info(`decision at ${width}${more}: Approve starts ${Math.round((choices[0]?.y ?? 0))}px down the screen`);
    expect(choices).toHaveLength(2);
    expect(choices[0]?.y).toBe(choices[1]?.y);
    for (const c of choices) {
      expect(c.height).toBeGreaterThanOrEqual(48);
      expect(c.y).toBeLessThanOrEqual(600);
    }
    expect((choices[1]?.x ?? 0) - (choices[0]?.right ?? 0)).toBeGreaterThanOrEqual(8);
    await p.close();
  });

  it('has every warning on the screen once Approve is chosen, clear of the bar that saves', async () => {
    const p = await open('decide', width, height);
    await p.getByRole('radio', { name: 'Approve' }).check();
    const note = p.getByRole('note', { name: 'Before you approve' });
    await settle(note);
    const seen = await note.evaluate((n) => ({ top: n.getBoundingClientRect().top, bottom: n.getBoundingClientRect().bottom, save: (document.querySelector('.action-bar') as HTMLElement).getBoundingClientRect().top }));
    // 120px is the tallest top bar that stays; 64px the bottom tabs the save bar would stand on.
    expect(seen.top).toBeGreaterThanOrEqual(120);
    expect(seen.bottom).toBeLessThanOrEqual(seen.save - 64);
    await p.close();
  });

  it('shows the receipt of a repayment from the top of its card, clear of the bar (issue #1795)', async () => {
    const p = await open('loan', width, height);
    await p.route('**/api/v1/**', (route) => route.fulfill({ status: 201, json: { receipt_no: 'RC-BR1-000123', loan_status: 'active', allocation: [], balances: { total_outstanding_minor: 37_805_600 } } }));
    await p.getByRole('button', { name: 'Record repayment' }).first().click();
    const card = p.locator('section.kept-part');
    await card.locator('form input').first().fill('1000000');
    await card.locator('form').evaluate((f) => f.scrollIntoView({ block: 'end' }));
    await card.locator('form button[type=submit]').click();
    const confirm = p.locator('dialog[open]').getByRole('button').last();
    if (await confirm.count()) await confirm.click();
    await p.getByRole('heading', { name: 'Repayment recorded' }).waitFor();
    await settle(card);
    const [top, bar] = await p.evaluate(() => [document.querySelector('section.kept-part'), document.querySelector('.staff-bar')].map((e, i) => { const b = e?.getBoundingClientRect(); return Math.round((i === 0 ? b?.top : b?.bottom) ?? -1); }));
    await p.close();
    expect(top).toBeGreaterThanOrEqual(bar ?? 0);
    expect(top).toBeLessThanOrEqual((bar ?? 0) + 40);
  });

  it('opens a loan on what is still to pay, what is late and the next payment', async () => {
    const p = await open('loan', width, height);
    const box = await p.locator('.ln-still').boundingBox();
    console.info(`loan at ${width}: the three figures end ${Math.round((box?.y ?? 0) + (box?.height ?? 0))}px down the screen`);
    expect((box?.y ?? 9999) + (box?.height ?? 0)).toBeLessThanOrEqual(height - 64);
    await p.close();
  });

  it('has one main action in the bar at the bottom of a loan and More on the first screen, and the rest one tap further', async () => {
    const p = await open('loan', width, height);
    const buttons = await p.getByRole('group', { name: 'Actions' }).getByRole('button').evaluateAll((all) => all.map((b) => { const r = b.getBoundingClientRect(); return { text: b.textContent, y: r.y, bottom: r.bottom, height: r.height, width: r.width }; }));
    expect(buttons.map((b) => b.text)).toEqual(['More', 'Record repayment']);
    // Issue #1506: the main one in the bar over the tabs, as wide as the page, More in the page over it.
    expect(buttons[0]?.bottom ?? Infinity).toBeLessThan(buttons[1]?.y ?? 0);
    expect(buttons[1]?.width ?? 0).toBeGreaterThanOrEqual(width - 33);
    for (const b of buttons) {
      expect(Math.min(b.height, b.width)).toBeGreaterThanOrEqual(48);
      expect(b.bottom).toBeLessThanOrEqual(height - 64);
    }
    await p.getByRole('button', { name: 'More', exact: true }).click();
    const sheet = p.getByRole('dialog', { name: 'More for this loan' });
    await settle(sheet);
    for (const h of await sheet.getByRole('button').evaluateAll((all) => all.map((b) => b.getBoundingClientRect().height))) expect(h).toBeGreaterThanOrEqual(48);
    await sheet.getByRole('button', { name: 'Payoff quote' }).click();
    await p.getByRole('heading', { name: 'Payoff quote' }).waitFor();
    await p.close();
  });

  it('shows the amount and the days late of every late loan with no swipe, and a 48px Call beside it', async () => {
    const p = await open('late', width, height);
    const rows = await p.getByRole('list', { name: 'Late loans' }).getByRole('listitem').evaluateAll((all) =>
      all.map((li) => {
        const call = (li.querySelector('.ln-call') as HTMLElement).getBoundingClientRect();
        const no = (li.querySelector('.late-loan-no') as HTMLElement).getBoundingClientRect();
        const facts = (li.querySelector('.late-loan-facts') as HTMLElement).getBoundingClientRect();
        return { right: call.right, callHeight: call.height, callWidth: call.width, factsRight: Math.max(facts.right, no.right), callLeft: call.left };
      }),
    );
    expect(rows).toHaveLength(8);
    for (const r of rows) {
      expect(r.right).toBeLessThanOrEqual(width);
      expect(r.factsRight).toBeLessThanOrEqual(r.callLeft);
      expect(Math.min(r.callHeight, r.callWidth)).toBeGreaterThanOrEqual(48);
    }
    await p.close();
  });
});

// Issue #1514: the member page opens on what is owed and the next payment, over next of kin and photos, with the payment in the bar.
describe.each([[390, 844, 1], [412, 915, 1], [320, 640, 1.3], [1366, 768, 1], [1920, 1080, 1]])('the member page at %i by %i, text %f times', (width, height, font) => {
  it.each(['0', '1', '2'])('says what is owed first, whole, and nothing is wider than the screen: %s loans', async (loans) => {
    const p = await open('member', width, height, 'Test Borrower 01', `&loans=${loans}&font=${font}`);
    expect(await p.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    expect(await broken(p)).toEqual([]);
    const at = async (selector: string) => (await p.locator(selector).first().boundingBox()) ?? { x: -1, y: -1, width: 0, height: 0 };
    const figure = await at('[data-testid=member-owes] .key-figure-value');
    const [loanCard, kin] = [await at('[data-tour=member-loans]'), await at('[data-tour=member-kin]')];
    const bar = await at('.action-bar .rt-primary');
    console.info(`member at ${width}, ${loans} loans: owed ends ${Math.round(figure.y + figure.height)}px, loans start ${Math.round(loanCard.y)}px, the button ${Math.round(bar.y)}px down`);
    expect(figure.y).toBeGreaterThan(0);
    expect(figure.y + figure.height).toBeLessThanOrEqual(height * 0.5);
    // Under the loans on a phone; beside them on a wide screen.
    if (width < 1200) expect(kin.y).toBeGreaterThan(loanCard.y + loanCard.height);
    else expect(kin.x).toBeGreaterThan(loanCard.x + loanCard.width);
    expect(await p.locator('.action-bar').count()).toBe(1);
    expect(bar.height).toBeGreaterThanOrEqual(48);
    expect(bar.y + bar.height).toBeLessThanOrEqual(height);
    expect(await p.locator('.action-bar').textContent()).toBe(loans === '0' ? 'Start a loan application' : 'Take a payment');
    // A card cuts off what runs past its edge, so the page width above cannot show it: measure each button against its card.
    if (loans !== '0') expect(await p.locator('[data-tour=member-loans] .ui-card .btn-block').count(), 'the application in the card').toBe(1);
    const past = await p.locator('.ui-card .btn-block').evaluateAll((all) =>
      all.flatMap((b) => {
        const [r, c] = [b.getBoundingClientRect(), (b.closest('.ui-card') as HTMLElement).getBoundingClientRect()];
        return r.left >= c.left + 8 && r.right <= c.right - 8 ? [] : [`${b.textContent}: ${r.left} to ${r.right} in ${c.left} to ${c.right}`];
      }),
    );
    expect(past, 'buttons past their card').toEqual([]);
    if (SHOTS) {
      await p.emulateMedia({ colorScheme: 'dark' });
      await p.screenshot({ path: `${SHOTS}/member-${width}-${loans}-dark.png`, fullPage: true });
    }
    await p.close();
  });

  it('asks which loan, then opens the payment under the figure', async () => {
    const p = await open('member', width, height, 'Test Borrower 01', `&loans=2&font=${font}`);
    await p.getByRole('button', { name: 'Take a payment' }).click();
    const sheet = p.getByRole('dialog', { name: 'Which loan is being paid?' });
    await settle(sheet);
    await sheet.getByRole('button', { name: /LN000209/ }).click();
    await p.getByRole('heading', { name: 'Payment on loan LN000209' }).waitFor();
    await p.getByLabel('Amount (UGX)').fill('38805600');
    expect(await p.locator('.action-bar').count()).toBe(1);
    expect(await p.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await p.close();
  });
});

it('keeps the full table on a laptop and on paper, and the rows off both', async () => {
  const wide = await open('loan', 1280, 900);
  expect(await wide.locator('.has-phone-rows table').first().isVisible()).toBe(true);
  expect(await wide.locator('.phone-rows').first().isVisible()).toBe(false);
  await wide.close();
  const phone = await open('loan', 412, 915);
  expect(await phone.locator('.has-phone-rows table').first().isVisible()).toBe(false);
  await phone.emulateMedia({ media: 'print' });
  expect(await phone.locator('.has-phone-rows table').first().isVisible()).toBe(true);
  expect(await phone.locator('.phone-rows').first().isVisible()).toBe(false);
  await phone.close();
});

it.each(['no-preference', 'reduce'] as const)('keeps the bar in reach far down a loan, motion: %s (issue #1442)', async (reducedMotion) => {
  const p = await open('loan', 360, 760);
  await p.emulateMedia({ reducedMotion });
  await p.evaluate(() => window.scrollTo(0, 600));
  await p.waitForTimeout(300);
  expect(await p.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  expect((await p.locator('.staff-bar').boundingBox())?.y).toBe(0);
  await p.close();
});

it('opens a payment to its parts by keyboard', async () => {
  const p = await open('loan', 412, 915);
  const summary = p.getByRole('list', { name: 'Payments' }).locator('summary').first();
  await summary.focus();
  await p.keyboard.press('Enter');
  expect(await p.getByRole('list', { name: 'Payments' }).getByText('Interest').first().isVisible()).toBe(true);
  expect((await summary.boundingBox())?.height).toBeGreaterThanOrEqual(48);
  await p.close();
});

// Issue #1778: on the Balances card the labels were smaller than their amounts and stood 3px higher.
describe.each(['light', 'dark'])('the balances of a loan, %s', (theme) => {
  it.each([320, 360, 390, 412])('have labels of their amounts\' size and on their baseline at %i wide', async (width) => {
    const p = await open('loan', width, 844);
    await p.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    const wrong = await p.evaluate(readBalances);
    await p.close();
    expect(wrong).toEqual([]);
  });
});
