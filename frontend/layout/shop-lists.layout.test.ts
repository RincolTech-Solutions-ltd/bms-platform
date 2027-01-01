import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';
import { LINES, checkScroll, measure, open, scrollTo, scrollToEnd } from './stock-list-checks';

// The shop lists on the header of My stock (issue #1402, ADR-216), at the sizes the issue sets, 412 by 915 and 360 by 760: at least 7
// whole rows on the first screen (6 on the smallest phone where a row takes two lines), the first at most 260px down, at most 100px fixed after a scroll of 1,000px, an empty list said on
// the first screen, 48px targets 8px apart and no sideways scroll.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

// `small`: how many whole rows show on 360 by 760 where it is not 7. Items and Customers who owe have a line on two lines in the rows of
// this test, and their main button has its bar over the tabs (issue #1506).
const LISTS: { name: string; params: string; empty: string; small?: number }[] = [
  { name: 'Items', params: 'page=items', small: 6, empty: 'No items found. Add one with Quick add, or choose another category.' },
  { name: 'Items, every shop chosen', params: 'page=items&shop=all', small: 6, empty: 'No items found. Add one with Quick add, or choose another category.' },
  { name: 'Customers who owe', params: 'page=buyers', small: 6, empty: 'No customers who owe yet. Add the first one with Add a customer.' },
  { name: 'Orders', params: 'page=orders', empty: 'No orders here. Take one with New order.' },
  { name: 'Supplier payments', params: 'page=payments', empty: 'No payments to suppliers yet. Add the first one with Pay a supplier.' },
  { name: 'Invoices and delivery notes', params: 'page=documents', empty: 'No documents found.' },
  { name: 'Quotations', params: 'page=quotations', empty: 'No quotations here. Make one with New quotation.' },
  { name: 'Purchase orders', params: 'page=purchases', empty: 'No purchase orders yet. Make the first one with New purchase order.' },
  { name: 'Goods received', params: 'page=receipts', empty: 'No goods have been received yet. Receive them against a purchase order, or with Receive goods without an order.' },
  { name: 'Supplier invoices', params: 'page=bills', empty: 'No supplier invoices yet. Add the first one with New supplier invoice.' },
];

describe.each(LISTS)('$name', ({ name, params, empty, small }) => {
  describe.each([[412, 915], [360, 760]])('at %i by %i', (width, height) => {
    it('shows the list first, and more of it after a scroll', async () => {
      const page = await open(browser, { width, height }, params, {}, 'shop-lists');
      const first = (await page.locator(LINES).first().boundingBox())?.y ?? Infinity;
      const m = await measure(page);
      console.log(`${name} at ${width} by ${height}: the first row ${Math.round(first)}px down, ${m.items} whole rows`);
      expect(first, 'how far down the first row is').toBeLessThanOrEqual(260);
      await checkScroll(page, `${name} at ${width} by ${height}`, { open: height < 800 ? small ?? 7 : 7, scrolled: 8 });
      await scrollTo(page, 1000);
      expect((await measure(page)).fixed, 'fixed after 1,000px').toBeLessThanOrEqual(100);
      await page.close();
    });

    it('says on the first screen that an empty list is empty', async () => {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
      await openLayout(page, `layout/shop-lists.html?${params}&count=0`, page.getByText(empty));
      await settle(page.locator('main'));
      const box = await page.getByText(empty).boundingBox();
      const tabs = await page.locator('.tab-bar').boundingBox();
      expect((box?.y ?? Infinity) + (box?.height ?? 0)).toBeLessThanOrEqual(tabs?.y ?? 0);
      await page.close();
    });

    it('gives every control of the header and the main button a 48px target, 8px from the next, clear of the last row', async () => {
      const page = await open(browser, { width, height }, params, {}, 'shop-lists');
      const targets = await page.locator('.staff-bar-top > button, .staff-bar-top .top-menu-button, .staff-bar-top .top-title, .lh-search input, .lh-search button, .lh-chips button, .action-bar :is(button, a)').evaluateAll((all) =>
        all.map((el) => {
          const box = el.getBoundingClientRect().toJSON() as DOMRect & { seen: number };
          // A chip that runs past the end of its row is there only as far as the row shows it.
          box.seen = Math.min(box.right, el.closest('.lh-chip-row')?.getBoundingClientRect().right ?? Infinity);
          return { name: `${el.className} ${el.textContent ?? ''}`.trim(), box };
        }).filter((t) => t.box.width > 0 && t.box.left < t.box.seen));
      expect(targets.length).toBeGreaterThanOrEqual(6);
      for (const [i, a] of targets.entries()) {
        expect(Math.min(a.box.width, a.box.height), a.name).toBeGreaterThanOrEqual(47.5);
        for (const b of targets.slice(i + 1)) {
          // The buttons at the end of the search field are part of it.
          if (a.name === '' && a.box.top === b.box.top) continue;
          expect(Math.max(b.box.left - a.box.seen, a.box.left - b.box.seen, b.box.top - a.box.bottom, a.box.top - b.box.bottom), `${a.name} to ${b.name}`).toBeGreaterThanOrEqual(7.5);
        }
      }
      await scrollToEnd(page);
      const last = await page.locator(LINES).last().boundingBox();
      const add = await page.locator('.action-bar').first().boundingBox({ timeout: 2000 }).catch(() => null);
      if (add) expect((last?.y ?? 0) + (last?.height ?? 0), 'the last row is clear of the bar').toBeLessThanOrEqual((add?.y ?? 0) + 0.5);
      await page.close();
    });
  });

  it('fits text twice the size at 360px', async () => {
    const page = await open(browser, { width: 360, height: 760 }, `${params}&font=2`, {}, 'shop-lists');
    const m = await measure(page);
    expect(m.sideways, m.past).toBeLessThanOrEqual(0);
    await scrollTo(page, 1500);
    expect((await measure(page)).gap).toBeLessThanOrEqual(1);
    await page.close();
  });
});

it('says how many there are of an item at the right, whole, and cuts its category before its price', async () => {
  const page = await open(browser, { width: 360, height: 760 }, 'page=items', {}, 'shop-lists');
  const lines = await page.locator('.stock-row').evaluateAll((all) => all.slice(0, 5).map((l) => {
    const own = l.getBoundingClientRect();
    const end = l.querySelector('.list-row-end')?.getBoundingClientRect();
    const price = l.querySelector('.stock-row-cut > :last-child');
    const text = l.querySelector('.list-row-text')?.getBoundingClientRect();
    return { note: price?.getBoundingClientRect().height ?? 99, price: (price?.getBoundingClientRect().right ?? Infinity) - (text?.right ?? 0), gap: (end?.left ?? 0) - (text?.right ?? Infinity), right: (end?.right ?? Infinity) - own.right };
  }));
  for (const l of lines) {
    expect(l.note, 'the price on two lines').toBeLessThanOrEqual(26);
    expect(l.price, 'the price is cut').toBeLessThanOrEqual(0.5);
    expect(l.gap, 'the quantity over the words').toBeGreaterThanOrEqual(0);
    expect(l.right).toBeLessThanOrEqual(0);
  }
  await page.close();
});

it.each([412, 360])('opens a customer in a sheet that fits %ipx, with the calls, the prices, the account and Edit', async (width) => {
  const page = await open(browser, { width, height: 760 }, 'page=buyers', {}, 'shop-lists');
  await page.getByRole('button', { name: /^Test Buyer 02/ }).click();
  const sheet = page.getByRole('dialog', { name: /^Test Buyer 02/ });
  await sheet.waitFor();
  await settle(page.locator('.sheet-panel'));
  expect(await sheet.locator('.sheet-body').evaluate((s) => s.scrollWidth - s.clientWidth)).toBeLessThanOrEqual(0);
  for (const target of [sheet.getByRole('link', { name: /^Call/ }), sheet.getByRole('button', { name: /^Change the prices/ }), sheet.getByRole('link', { name: /^Open the account/ }), sheet.getByRole('button', { name: /^Edit/ })]) {
    expect((await target.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(47.5);
  }
  await page.close();
});

it.each(['documents', 'purchases', 'bills', 'return', 'receive'])('says a switched off page is off, its title clear of the bar and still at the top, with the way to switch it on: %s (issue #1412)', async (list) => {
  for (const [width, height] of [[412, 915], [360, 760]] as const) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/shop-lists.html?page=${list}&access=none`, page.getByText(/ switched off for this business\.$/));
    await settle(page.locator('main'));
    expect(await page.getByText('You do not have access').count()).toBe(0);
    const title = await page.getByRole('heading', { level: 1 }).boundingBox();
    const bar = await page.locator('.staff-bar').boundingBox();
    const gap = (title?.y ?? 0) - ((bar?.y ?? 0) + (bar?.height ?? 0));
    expect(gap).toBeGreaterThanOrEqual(8);
    expect(gap).toBeLessThanOrEqual(24);
    // One row, and a second line for the longest name on the smallest phone (issue #1505): a title is one size, and never cut.
    expect(title?.height ?? 0, 'the title row').toBeLessThanOrEqual(list === 'receive' && width === 360 ? 66 : 48);
    const button = await page.getByRole('link', { name: 'Switch them on in Retail settings' }).boundingBox();
    expect(button?.height ?? 0).toBeGreaterThanOrEqual(47.5);
    expect((button?.x ?? 0) + (button?.width ?? 0)).toBeLessThanOrEqual(width);
    await page.close();
  }
});

it.each([[412, 915], [360, 760]])('lands on the switch the button named, clear of the bar, and stays there when our letters replace the phone\'s own, in Retail settings at %i by %i (issue #1412)', async (width, height) => {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  // Wider letters at first, as before the web font is there: the words above take more lines, then fewer. No scroll anchoring, as in Safari.
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    document.documentElement.style.overflowAnchor = 'none';
    const wide = document.createElement('style');
    wide.id = 'wide';
    wide.textContent = '* { letter-spacing: 0.08em !important; }';
    document.head.append(wide);
  }));
  await openLayout(page, 'layout/shop-lists.html?page=settings&access=none#cap-returns', page.locator('#cap-returns'));
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('li')?.id)).toBe('cap-returns');
  await page.evaluate(() => document.fonts.ready);
  const clear = async (when: string) => {
    await settle(page.locator('#cap-returns'));
    const row = await page.locator('#cap-returns').boundingBox();
    const bar = await page.locator('.staff-bar').boundingBox();
    expect(row?.y ?? 0, when).toBeGreaterThanOrEqual((bar?.y ?? 0) + (bar?.height ?? 0));
    expect((row?.y ?? 0) + (row?.height ?? 0), when).toBeLessThanOrEqual((await page.locator('.tab-bar').boundingBox())?.y ?? 0);
  };
  await clear('with wide letters');
  const tall = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.evaluate(() => document.getElementById('wide')?.remove());
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(tall - 40);
  await clear('with our letters');
  await page.close();
});

it.each([[412, 915, 'a wheel'], [360, 760, 'a wheel'], [360, 760, 'focus elsewhere'], [360, 760, 'a scroll with no gesture']] as const)('lands on Plan and modules and stays on it while the cards above load, at %i by %i, until %s (issue #1412)', async (width, height, moves) => {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  // Safari has no scroll anchoring; without it here, only the page itself can hold the place.
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.overflowAnchor = 'none'; }));
  await openLayout(page, 'layout/shop-lists.html?page=setup#plan', page.locator('#plan'));
  await settle(page.locator('#plan'));
  const before = await page.evaluate(() => document.documentElement.scrollHeight);
  // Only now do the cards above come (issue #1812).
  await page.evaluate(() => dispatchEvent(new Event('late-cards')));
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(before + 100);
  await settle(page.locator('#plan'));
  const plan = await page.locator('#plan').boundingBox();
  const bar = await page.locator('.staff-bar').boundingBox();
  const under = (plan?.y ?? 0) - ((bar?.y ?? 0) + (bar?.height ?? 0));
  expect(under, 'clear of the bar').toBeGreaterThanOrEqual(0);
  expect(under, 'right under the bar').toBeLessThanOrEqual(80);
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('plan');
  // The person takes over: what grows after that moves nothing back.
  if (moves === 'a wheel') await page.mouse.wheel(0, -300);
  else if (moves === 'a scroll with no gesture') await page.evaluate(() => window.scrollBy(0, -300));
  else await page.evaluate(() => document.querySelector<HTMLElement>('main a[href], main button')?.focus());
  await page.waitForTimeout(200);
  const at = await page.evaluate(() => scrollY);
  await page.evaluate(() => { const more = document.createElement('div'); more.style.height = '200px'; document.querySelector('main')?.append(more); });
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => scrollY)).toBe(at);
  expect((await page.locator('#plan').boundingBox())?.y ?? 0, 'the person has moved off the section').toBeGreaterThan((plan?.y ?? 0) + 100);
  await page.close();
});

it.each([[412, 915], [360, 760]])('has the one-row bar and a small title on a form no list names too, New supplier credit note, at %i by %i (issue #1412)', async (width, height) => {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await openLayout(page, 'layout/shop-lists.html?page=supplier-credit', page.getByRole('heading', { level: 1, name: 'New supplier credit note' }));
  await settle(page.locator('main'));
  expect((await page.locator('.staff-bar').boundingBox())?.height ?? 0).toBeLessThanOrEqual(64);
  expect(await page.locator('.staff-bar .breadcrumbs').count()).toBe(0);
  expect((await page.locator('main input').first().boundingBox())?.y ?? Infinity, 'the first box').toBeLessThanOrEqual(300);
  await page.close();
});

it.each([412, 360])('keeps New order in the bar at the foot of Orders, full width over the tabs, at %ipx', async (width) => {
  const page = await open(browser, { width, height: 760 }, 'page=orders', {}, 'shop-lists');
  const bar = await page.locator('.action-bar button').boundingBox();
  const tabs = await page.locator('.tab-bar').boundingBox();
  expect(bar?.width ?? 0).toBeGreaterThanOrEqual(width - 40);
  expect((bar?.y ?? 0) + (bar?.height ?? 0)).toBeLessThanOrEqual(tabs?.y ?? 0);
  await page.close();
});

it.each(['orders', 'payments', 'receipts', 'bills', 'purchases', 'quotations', 'documents'])('keeps every record to the same two lines at 360px, a long name, a large amount and a late one among them: %s', async (list) => {
  const page = await open(browser, { width: 360, height: 760 }, `page=${list}`, {}, 'shop-lists');
  const heights = await page.locator('.ps-line').evaluateAll((all) => all.slice(0, 7).map((l) => Math.round(l.getBoundingClientRect().height)));
  expect(Math.max(...heights), heights.join(' ')).toBeLessThanOrEqual(56);
  // A heading on two lines would make what stays fixed too tall.
  for (const h of await page.locator('.lh-heads .ps-headings > span').evaluateAll((all) => all.map((s) => ({ text: s.textContent, height: s.getBoundingClientRect().height })))) expect(h.height, h.text ?? '').toBeLessThanOrEqual(20);
  await page.close();
});

it.each(['payments', 'bills'])('never cuts an amount or a day of a record, nine digits among them, and stands each under its heading, at 360px: %s', async (list) => {
  const page = await open(browser, { width: 360, height: 760 }, `page=${list}`, {}, 'shop-lists');
  const heads = await page.locator('.lh-heads .ps-headings > span').evaluateAll((all) => all.map((h) => h.getBoundingClientRect().toJSON() as DOMRect));
  const lines = await page.locator('.ps-line').evaluateAll((all) => all.slice(0, 6).map((l) => [...l.querySelectorAll('.ps-figure')].map((f) => ({ right: f.getBoundingClientRect().right, over: f.scrollWidth - f.clientWidth }))));
  for (const line of lines) {
    for (const i of [1, 2]) {
      expect(Math.abs((line[i]?.right ?? 0) - (heads[i]?.right ?? 0))).toBeLessThanOrEqual(1);
      expect(line[i]?.over ?? 1).toBeLessThanOrEqual(0);
    }
  }
  // An amount in the first column is not cut either, nor does it reach the day beside it.
  const owed = await page.locator('.ps-line').evaluateAll((all) => all.slice(0, 6).flatMap((l) => {
    const amount = l.querySelector('.record-amount');
    const box = amount?.closest('.ps-figure')?.getBoundingClientRect();
    return amount && box ? [{ text: amount.textContent, over: amount.getBoundingClientRect().right - box.right }] : [];
  }));
  if (list === 'bills') expect(owed[0]?.text).toBe('999,999,999');
  for (const o of owed) expect(o.over, o.text ?? '').toBeLessThanOrEqual(0.5);
  await page.close();
});

// Issue #1407 (ui-rules rule 62): the two stock forms under the same bar start with the box a person fills first.
describe.each([['Buy stock', 'page=buy'], ['Count stock', 'page=count']])('%s', (name, params) => {
  const show = async (width: number, height: number, more = '') => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
    const box = page.getByRole('button', { name: /by name, code or category/ }).first();
    await openLayout(page, `layout/shop-lists.html?${params}${more}`, box);
    await settle(page.locator('main'));
    const at = await box.boundingBox();
    const bar = await page.locator('.action-bar').boundingBox();
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    return { page, top: at?.y ?? Infinity, bottom: (at?.y ?? Infinity) + (at?.height ?? 0), bar: bar?.y ?? 0, sideways };
  };

  it.each([[390, 800], [412, 900], [360, 760]])('has its first box at most 300px down at %i by %i', async (width, height) => {
    const { page, top, sideways } = await show(width, height);
    expect(top).toBeLessThanOrEqual(300);
    expect(sideways).toBeLessThanOrEqual(0);
    expect(await page.getByRole('heading', { level: 1, name }).isVisible()).toBe(true);
    await page.close();
  });

  it('keeps the first box on the first screen with no internet, the offline words over it', async () => {
    const { page, top, bottom, bar } = await show(390, 800, '&offline=1');
    const words = await page.getByTestId(name === 'Buy stock' ? 'offline-form-note' : 'count-offline-before').boundingBox();
    expect((words?.y ?? Infinity) + (words?.height ?? 0)).toBeLessThanOrEqual(top);
    expect(bottom).toBeLessThanOrEqual(bar);
    await page.close();
  });

  it('keeps it on the first screen with text twice the size', async () => {
    const { page, bottom, bar, sideways } = await show(412, 900, '&font=2');
    expect(bottom).toBeLessThanOrEqual(bar);
    expect(sideways).toBeLessThanOrEqual(0);
    await page.close();
  });
});

// Issue #1407: the other daily forms. The first box is on top, the amount of a money form on the first screen over the save bar, the bar
// at most 80px with its words on one line and nothing of the page showing under it, and no error before anything was typed.
const FORMS = [
  { name: 'Sell', page: 'sell' },
  { name: 'Move stock', page: 'move' },
  { name: 'Usage and damage', page: 'usage' },
  { name: 'Quick add', page: 'quick' },
  { name: 'Add banking', page: 'banking', amount: '#banking-amount' },
  { name: 'Add savings', page: 'savings', amount: '#savings-amount' },
  { name: 'Add expense', page: 'expense', amount: '#expense-amount' },
  { name: 'Add withdrawal', page: 'withdrawal', amount: '#withdrawal-amount' },
  { name: 'New advance', page: 'advance', amount: '#advance-principal' },
  { name: 'Repay an advance', page: 'repay', amount: '#repay-amount' },
  { name: 'Pay a supplier', page: 'pay', amount: '#pay-amount' },
  { name: 'Take goods back', page: 'return' },
  { name: 'Receive goods without an order', page: 'receive' },
  { name: 'New loan application', page: 'new-application', amount: '#af-requested-principal-minor', file: 'loan-pages' },
  // What the item is worth is an estimate the person may leave empty, so it is not an amount the form is about.
  { name: 'Register collateral', page: 'new-collateral', file: 'loan-pages' },
  { name: 'Existing loans', page: 'existing', amount: '#el-principal-minor', file: 'loan-pages' },
];
// Existing loans: the answer is read before the loan is recorded, so a finger that taps Check twice never records it.
it.each([[412, 915], [360, 760]])('records no old loan by a second tap where Check was pressed, and by one tap on Record after it is read, at %i by %i', async (width, height) => {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await openLayout(page, 'layout/loan-pages.html?page=existing', page.locator('#el-principal-minor'));
  await page.locator('#el-member-id').fill('M000201');
  await page.getByRole('button', { name: /M000201/ }).tap();
  await page.locator('#el-product-id').selectOption('p1');
  await page.locator('#el-principal-minor').fill('1200000');
  await page.locator('#el-disbursement-date').fill('2026-01-15');
  const check = page.locator('.action-bar button');
  const at = await check.boundingBox();
  const [x, y] = [(at?.x ?? 0) + (at?.width ?? 0) / 2, (at?.y ?? 0) + (at?.height ?? 0) / 2];
  const record = page.getByRole('button', { name: 'Record and send for approval' });
  await page.touchscreen.tap(x, y);
  await record.waitFor();
  for (const wait of [0, 400, 1200]) {
    await page.waitForTimeout(wait);
    await page.touchscreen.tap(x, y);
  }
  expect(await page.locator('html').getAttribute('data-recorded')).toBeNull();
  const bar = await page.locator('.action-bar').boundingBox();
  expect(bar?.height ?? Infinity).toBeLessThanOrEqual(80);
  // The person is at the answer, over the bar; Record is the one brand button, reached at its end.
  expect((await page.getByRole('heading', { name: 'What it would be' }).boundingBox())?.y ?? Infinity).toBeLessThan((bar?.y ?? 0) / 2);
  expect(await page.locator('main .rt-primary').count()).toBe(1);
  await record.tap();
  await page.getByText(/Recorded LN000101/).waitFor();
  expect(await page.locator('html').getAttribute('data-recorded')).toBe('1');
  await page.close();
});

// The one bar is held to the bottom of the screen on pages that are no form too: their last words can be read over it.
it.each([
  ['Orders', 'shop-lists.html?page=orders'],
  ['an import', 'import-screens.html?screen=run'],
])('leaves nothing under the bar at the end of a page that is no form: %s', async (_name, path) => {
  for (const [width, height, font] of [[412, 915, 1], [360, 760, 2]] as const) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/${path}&font=${font}`, page.locator('.action-bar').first());
    await settle(page.locator('main'));
    expect(await page.locator('.action-bar').evaluate((b) => getComputedStyle(b).position)).toBe('fixed');
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = await page.evaluate(() => Math.max(...[...document.querySelectorAll('main *')].filter((e) => !e.closest('.action-bar, .visually-hidden') && e.checkVisibility()).map((e) => e.getBoundingClientRect().bottom)));
    expect(last, `the end of the page over the bar at ${width}`).toBeLessThanOrEqual((await page.locator('.action-bar').boundingBox())?.y ?? 0);
    await page.close();
  }
});

const FIRST_BOX = 'main :is(input, select, textarea, .ip-open)';

describe.each(FORMS)('$name', ({ name, page: form, amount, file = 'shop-lists' }: { name: string; page: string; amount?: string; file?: string }) => {
  it.each([[412, 915], [360, 760]])('shows its first box, its amount and its save bar at %i by %i', async (width, height) => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/${file}.html?page=${form}`, page.locator(amount ?? FIRST_BOX).first());
    await settle(page.locator('main'));
    expect(await page.getByRole('heading', { level: 1, name }).isVisible()).toBe(true);
    const first = await page.locator(FIRST_BOX).first().boundingBox();
    expect(first?.y ?? Infinity, 'how far down the first box is').toBeLessThanOrEqual(300);
    expect(first?.height ?? 0).toBeGreaterThanOrEqual(24);
    const bar = await page.locator('.action-bar').boundingBox();
    const tabs = await page.locator('.tab-bar').boundingBox();
    expect(bar?.height ?? Infinity, 'the save bar').toBeLessThanOrEqual(80);
    // At the bottom of the screen, right on the tabs, on a form too short to scroll as well, its button and label in the middle.
    expect(Math.abs((bar?.y ?? Infinity) + (bar?.height ?? 0) - (tabs?.y ?? 0)), 'from the bar to the tabs').toBeLessThanOrEqual(1);
    const off = await page.locator('.action-bar .rt-primary').evaluate((b) => { const r = document.createRange(); r.selectNodeContents(b); const [t, own] = [r.getBoundingClientRect(), b.getBoundingClientRect()]; return Math.abs(t.left + t.right - own.left - own.right) / 2; });
    expect(off, 'the label off the middle').toBeLessThanOrEqual(2);
    // The label on one line.
    const label = await page.locator('.action-bar .rt-primary').evaluate((b) => { const r = document.createRange(); r.selectNodeContents(b); return r.getBoundingClientRect().height; });
    expect(label).toBeLessThanOrEqual(36);
    if (amount) {
      const box = await page.locator(amount).boundingBox();
      expect((box?.y ?? Infinity) + (box?.height ?? 0), 'the amount over the bar').toBeLessThanOrEqual(bar?.y ?? 0);
    }
    expect(await page.locator('main :is(.rt-flag, .alert-danger, .field-error, [aria-invalid="true"])').count(), 'errors as it opens').toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    // At the end of the page nothing of the form is left under the bar.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = await page.evaluate(() => Math.max(...[...document.querySelectorAll('main *')].filter((e) => !e.closest('.action-bar, .visually-hidden') && e.checkVisibility()).map((e) => e.getBoundingClientRect().bottom)));
    expect(last, 'the end of the page over the bar').toBeLessThanOrEqual((await page.locator('.action-bar').boundingBox())?.y ?? 0);
    await page.close();
  });

  it('fits text twice the size at 360px', async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 760 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/${file}.html?page=${form}&font=2`, page.locator(FIRST_BOX).first());
    await settle(page.locator('main'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    // The first box and Save can both be reached as the form opens: the box starts over the bar, and the whole button is over the tabs.
    const first = await page.locator(FIRST_BOX).first().boundingBox();
    const bar = await page.locator('.action-bar').boundingBox();
    const save = await page.locator('.action-bar .rt-primary').boundingBox();
    const tabs = await page.locator('.tab-bar').boundingBox();
    expect((first?.y ?? Infinity) + (first?.height ?? 0), 'the first box over the bar').toBeLessThanOrEqual(bar?.y ?? 0);
    expect(save?.y ?? -1).toBeGreaterThanOrEqual(0);
    expect((save?.y ?? Infinity) + (save?.height ?? 0), 'Save over the tabs').toBeLessThanOrEqual((tabs?.y ?? 0) + 0.5);
    // Pressed where it stands, nothing else takes the tap.
    expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x as number, y as number)?.closest('.action-bar .rt-primary'), [(save?.x ?? 0) + (save?.width ?? 0) / 2, (save?.y ?? 0) + (save?.height ?? 0) / 2])).toBe(true);
    await page.close();
  });
});

it.each(['buy', 'count', 'sell', 'move', 'receive'])('stands a 48px scan button inside the end of the item search: %s', async (form) => {
  const page = await browser.newPage({ viewport: { width: 360, height: 760 }, hasTouch: true, isMobile: true });
  await openLayout(page, `layout/shop-lists.html?page=${form}`, page.locator('.ip-scan'));
  await settle(page.locator('main'));
  const scan = await page.locator('.ip-scan').boundingBox();
  const field = await page.locator('.ip-field').boundingBox();
  expect(Math.min(scan?.width ?? 0, scan?.height ?? 0)).toBeGreaterThanOrEqual(47.5);
  expect((scan?.x ?? 0) + (scan?.width ?? 0)).toBeLessThanOrEqual((field?.x ?? 0) + (field?.width ?? 0) + 0.5);
  expect(await page.locator('[data-scan-box]').count(), 'no Scan box until it is asked for').toBe(0);
  await page.close();
});

it('asks how to scan over the whole screen, the bars above and below included (issue #1407)', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  await openLayout(page, 'layout/shop-lists.html?page=sell', page.locator('.ip-scan'));
  await page.locator('.ip-scan').click();
  await page.locator('.camera-scan button').first().waitFor();
  const covers = await page.evaluate(() => [4, window.innerHeight / 2, window.innerHeight - 100, window.innerHeight - 4].map((y) => !!document.elementFromPoint(window.innerWidth / 2, y)?.closest('.camera-scan')));
  expect(covers).toEqual([true, true, true, true]);
  await page.close();
});

it('reads a note on a phone top to bottom, its bold words and the rest in one flow (issue #1129)', async () => {
  const page = await browser.newPage({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
  await openLayout(page, 'layout/shop-lists.html?page=withdrawal&offline=1', page.getByTestId('offline-form-note'));
  const flow = await page.getByTestId('offline-form-note').evaluate((note) => {
    const lines = (n: Node) => { const r = document.createRange(); r.selectNodeContents(n); return r.getClientRects(); };
    const box = note.getBoundingClientRect();
    return { widest: Math.max(...[...lines(note)].map((r) => r.width)) / box.width, tall: box.height };
  });
  expect(flow.widest, 'a line of the note across it, never a thin column').toBeGreaterThan(0.6);
  // The same rule for a box that is a column: a paragraph, then its buttons under it.
  const below = await page.evaluate(() => {
    const box = document.createElement('div');
    box.className = 'alert alert-warning stack';
    box.innerHTML = '<p>Test words of a question that takes more than one line on a phone.</p><p class="cluster"><button type="button">Test yes</button></p>';
    document.querySelector('main')?.append(box);
    const [words, buttons] = [...box.children].map((c) => c.getBoundingClientRect());
    return (buttons?.top ?? 0) - (words?.bottom ?? 0);
  });
  expect(below).toBeGreaterThanOrEqual(0);
  await page.close();
});

describe('one spacing and one background for the forms on a phone (issue #1407)', () => {
  it.each(['quick', 'pay', 'receive', 'withdrawal'])('%s: 6px from a label to its box, and the page behind the fields', async (form) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/shop-lists.html?page=${form}`, page.locator(FIRST_BOX).first());
    await settle(page.locator('main'));
    const gaps = await page.evaluate(() => [...document.querySelectorAll<HTMLInputElement>('main form :is(input:not([type="radio"], [type="checkbox"], [type="file"], [type="date"]), select)')]
      .filter((b) => b.checkVisibility() && b.labels?.[0] && !b.labels[0].contains(b) && !b.labels[0].parentElement?.querySelector('.help-tip'))
      .map((b) => Math.round(b.getBoundingClientRect().top - (b.labels?.[0]?.getBoundingClientRect().bottom ?? 0))));
    expect(gaps.length).toBeGreaterThan(0);
    for (const gap of gaps) expect(gap).toBeLessThanOrEqual(8);
    await page.close();
  });

  it.each(['quick', 'sell'])('%s: no white behind the fields', async (form) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/shop-lists.html?page=${form}`, page.locator(FIRST_BOX).first());
    expect(await page.locator('.form-lock, .sale-lock').first().evaluate((f) => getComputedStyle(f).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    await page.close();
  });
});

describe('the help on a phone (issue #1407)', () => {
  // Issue #1412: one question box, whatever may be asked in it, with at least four common questions whole over the tabs.
  it.each([
    [412, 915, '&ask=off'], [360, 760, '&ask=off'],
    [412, 915, '&net=1'], [360, 760, '&net=1'],
    [412, 915, '&net=1&figures=1'], [360, 760, '&net=1&figures=1'],
  ])('has one question box and four common questions on the first screen at %i by %i (%s)', async (width, height, params) => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/shop-lists.html?page=help${params}`, page.getByRole('list', { name: 'Common questions' }));
    await settle(page.locator('main'));
    expect(await page.locator('main :is(input, textarea)').count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Ask', exact: true }).count()).toBe(params.includes('net=1') ? 1 : 0);
    expect(await page.getByRole('button', { name: 'Get the figure' }).count()).toBe(params.includes('figures=1') ? 1 : 0);
    const bar = (await page.locator('.tab-bar').boundingBox())?.y ?? 0;
    const rows = await page.getByRole('list', { name: 'Common questions' }).getByRole('link').evaluateAll((all) => all.map((a) => a.getBoundingClientRect().toJSON() as DOMRect));
    expect(rows.filter((r) => r.bottom <= bar).length, 'common questions on the first screen').toBeGreaterThanOrEqual(4);
    for (const r of rows) expect(r.height).toBeGreaterThanOrEqual(48);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.close();
  });

  it.each([[412, 915], [360, 760]])('starts the answer, and the box to ask in, at most 300px down at %i by %i', async (width, height) => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/shop-lists.html?page=answer', page.locator('.help-steps').first());
    await settle(page.locator('main'));
    expect((await page.locator('main h1').boundingBox())?.y ?? Infinity).toBeLessThanOrEqual(100);
    const answer = await page.locator('main :is([data-tour="help-article-intro"], .help-video, .help-steps)').first().boundingBox();
    expect(answer?.y ?? Infinity, 'how far down the answer starts').toBeLessThanOrEqual(300);
    await openLayout(page, 'layout/shop-lists.html?page=help', page.locator(FIRST_BOX).first());
    await settle(page.locator('main'));
    expect((await page.locator(FIRST_BOX).first().boundingBox())?.y ?? Infinity).toBeLessThanOrEqual(300);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.close();
  });
});
