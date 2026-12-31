import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Me } from '../src/api/client';
import { businessToday } from '../src/api/business-day';
import { mockMe } from '../src/api/retail-mock';
import { openLayout } from './open';

// A cold start after one earlier online visit (issue #1032, ADR-146), in a real browser (layout/offline-start.html,
// the app's own route tree, so the real staff shell and the real screens): (a) offline, every request rejecting at
// once, and (b) a black hole, navigator.onLine staying true and every request left unanswered. Both must reach the
// real Sell screen (/staff/retail/sale) within 10 seconds, and from there the real All sales screen (/staff/retail/sales) with its saved
// figures within 3 seconds of opening it, and (b) must show the offline banner inside the same budget. The pilot shop owner's own case was (b): a Chrome tab
// with mobile data off showing "connected" while nothing answers. Both then go back to Sell and record a cash sale
// from the item the first online visit saved to this device, and the outbox holds it (brief item 3). Every id, name
// and amount below is invented.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

// The first-run tours are already dealt with on this person's earlier visit, as a returning seller's are.
const me = { ...mockMe('sales'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.default_branch_id ?? '';
// What the real All sales screen draws first: each year's total and count from the sales summary, read once online and
// kept on the device (ADR-116); the count is the mark the saved read is what shows.
const SAVED_SALES = '1032 sales';
const TODAY = businessToday();
const BUDGET_MS = 10_000;
/** All sales opens from what is saved, with the app already there: its own limit from the tap, never what Sell left over (issue #1587). */
const NEXT_SCREEN_MS = 3_000;

/** How much of BUDGET_MS is left since `started`, for a chain of waits to share one overall deadline. Playwright reads
 * a timeout of 0 as "never", so at least 1ms once the budget is spent: an instant failure, never a hang. */
function budgetLeft(started: number): () => number {
  return () => Math.max(1, BUDGET_MS - (Date.now() - started));
}

/** Moves to `to` through the app's own router, as a tap on one of its links does. */
async function go(page: Page, to: string): Promise<void> {
  await page.evaluate((path) => {
    void (window as unknown as { appRouter: { navigate(o: { to: string }): Promise<void> } }).appRouter.navigate({ to: path });
  }, to);
}

const sellScreen = (page: Page) => page.getByRole('heading', { name: 'Sell', level: 1 });
const savedSales = (page: Page) => page.getByText(SAVED_SALES).first();

/** Brief item 3: on the real Sell screen, builds a cash sale from the item the first online visit saved to this device
 * (the screen's own offline item picker, full screen on a phone) and keeps it on the phone, the default method needing
 * no field of its own; the staff bar's sync button then counts it waiting. Its own budget: a sale built by hand takes
 * longer than the screen opening, and the brief asks only that it can be done, not inside the same window. */
async function recordACashSale(page: Page): Promise<void> {
  const left = budgetLeft(Date.now());
  await page.getByRole('button', { name: /by name, code or category/ }).click({ timeout: left() });
  await page.getByRole('combobox', { name: /Find an item/ }).fill('test');
  await page.getByRole('option', { name: /Test item 1032/ }).first().click({ timeout: left() });
  await page.getByRole('button', { name: /^Save on this phone/ }).click({ timeout: left() });
  await page.getByTestId('receipt-number').waitFor({ timeout: left() });
  expect(await page.getByTestId('receipt-number').innerText()).toContain('provisional');
  await page.getByRole('button', { name: /1 waiting to sync/ }).waitFor({ timeout: left() });
}

/** Opens the app once online on Sell and then All sales, which saves the profile, the catalogue and the sales read to
 * this device, then returns the page for the test to reopen under whatever network condition it chooses. */
async function firstOnlineVisit(): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  // Playwright tries the most recently added matching route first, so the catch-all goes first: it only catches what
  // the specific routes after it do not. Scoped to the backend's own prefix, /api/v1/, never plain /api/: the page's
  // own modules live under src/api/, and a broader glob would answer those script requests with JSON.
  await page.route('**/api/v1/**', (route) => route.fulfill({ status: 200, json: {} }));
  await page.route('**/api/v1/auth/refresh', (route) => route.fulfill({ json: { access_token: 'test-token-1032' } }));
  await page.route('**/api/v1/me', (route) => route.fulfill({ json: me }));
  await page.route('**/api/v1/retail/products**', (route) => route.fulfill({
    json: { items: [{ id: 'p1', code: 'TST-0001', description: 'Test item 1032', unit: 'piece', category: 'Test', sell_minor: 1000, active: true, qty: '10.000' }] },
  }));
  // The stock read that decides the branch: Test Branch A holds stock, so the shell opens there.
  await page.route('**/api/v1/retail/reports/valuation**', (route) => route.fulfill({ json: { rows: [{ branch_id: branch, qty: '10.000' }] } }));
  await page.route('**/api/v1/retail/sales/summary?**', (route) => route.fulfill({
    // One answer for every level (All sales asks for the days and the ways of paying, issue #1509): today, whose key is a day.
    json: { group_by: 'day', levels: ['day'], has_more: false, currency: 'UGX', available_levels: ['day'], items: [{ key: TODAY, label: TODAY, period: TODAY, from: TODAY, to: TODAY, sales_count: 1032, total_minor: 7654321 }] },
  }));
  // No billing notice: a business that is paid up (a notice that cannot be read shows no banner).
  await page.route('**/api/v1/billing/notice', (route) => route.fulfill({ status: 404, json: {} }));
  await page.route('**/healthz', (route) => route.fulfill({ json: { status: 'UP' } }));
  await openLayout(page, 'layout/offline-start.html', sellScreen(page));
  await go(page, '/staff/retail/sales');
  await savedSales(page).waitFor();
  // The kept reads write to the device SAVE_AFTER_MS (2 s) after the read lands; this clears it before reopening.
  await page.waitForTimeout(2500);
  return page;
}

/** Waits for `what`; when it does not come in time, the failure says what the page showed instead (issue #1587). */
async function inTime(page: Page, what: Locator, ms: number, name: string): Promise<void> {
  await what.waitFor({ timeout: ms }).catch(async (e: unknown) => {
    const now = await page.evaluate(() => ({
      openFor: Math.round(performance.now()),
      online: navigator.onLine,
      title: document.title,
      text: (document.body.innerText || '(nothing on the page)').slice(0, 600),
    })).catch((lost: unknown) => String(lost));
    throw new Error(`${name} did not come within the ${ms} ms it had left. The page: ${JSON.stringify(now)}`, { cause: e });
  });
}

/** A cold start from the page's own address: Sell inside the 10 seconds the person is promised, then All sales inside its own limit. */
async function reopen(page: Page, what: string): Promise<() => number> {
  const started = Date.now();
  const left = budgetLeft(started);
  await page.reload();
  await inTime(page, sellScreen(page), left(), `${what}: the Sell screen`);
  console.log(`${what}: reached the real Sell screen in ${Date.now() - started}ms`);
  const tapped = Date.now();
  await go(page, '/staff/retail/sales');
  await inTime(page, savedSales(page), NEXT_SCREEN_MS, `${what}: the All sales screen`);
  console.log(`${what}: reached the real All sales screen with its saved figures ${Date.now() - tapped}ms later`);
  expect(await page.evaluate(() => (window as unknown as { wentToSignIn?: boolean }).wentToSignIn)).toBeUndefined();
  return left;
}

describe('a cold start after one online visit (issue #1032)', () => {
  it('offline, every request rejecting at once: reaches the real Sell screen within 10 seconds, then All sales, and records a cash sale', async () => {
    const page = await firstOnlineVisit();
    await page.addInitScript(() => Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => false }));
    // Scoped to the backend only: the reload still loads the app's own files (there is no service worker here).
    await page.route('**/api/v1/**', (route) => route.abort('internetdisconnected'));
    await page.route('**/healthz', (route) => route.abort('internetdisconnected'));
    await reopen(page, 'offline reopen');
    await go(page, '/staff/retail/sale');
    await recordACashSale(page);
    await page.close();
  });

  it('a black hole, navigator.onLine true and every request left unanswered: reaches the real Sell screen and the offline banner within 10 seconds, All sales too, and records a cash sale', async () => {
    const page = await firstOnlineVisit();
    // No navigator.onLine override: the device still says it is connected, as the owner's phone did. The handlers never
    // fulfil, continue or abort, so every matching request stays pending for good: the black hole.
    await page.route('**/api/v1/**', () => {});
    await page.route('**/healthz', () => {});
    const started = Date.now();
    const left = await reopen(page, 'black hole reopen');
    await inTime(page, page.locator('.offline-banner'), left(), 'the offline banner');
    expect(await page.locator('.offline-banner').innerText()).toContain('You are offline');
    console.log(`black hole reopen: the offline banner showed at ${Date.now() - started}ms`);
    await go(page, '/staff/retail/sale');
    await recordACashSale(page);
    await page.close();
  });

  it('the session refresh answering but every other request left unanswered: the patient backstop opens the real Sell screen on what is saved within 10 seconds, then All sales', async () => {
    const page = await firstOnlineVisit();
    // The one path the refresh's own deadline never reaches (ADR-146 decision 2): the cookie still rotates, so the app is
    // not known offline, while the profile, the stock read and every screen's read hang. PATIENT_LOADING_MS (8 s, counted
    // from opening the app, issue #1587) must open the saved profile and the stored branch, whatever is still not answering.
    await page.route('**/api/v1/**', () => {});
    await page.route('**/healthz', () => {});
    await page.route('**/api/v1/auth/refresh', (route) => route.fulfill({ json: { access_token: 'test-token-1032' } }));
    await reopen(page, 'refresh answers, the rest hangs');
    await go(page, '/staff/retail/sale');
    await recordACashSale(page);
    await page.close();
  });

  it('a black hole with nothing saved on the phone: the sign-in page within 10 seconds, never an endless Loading', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.route('**/api/v1/**', () => {});
    await page.route('**/healthz', () => {});
    const started = Date.now();
    await page.goto(`${inject('layoutBase')}layout/offline-start.html`);
    await inTime(page, page.getByRole('heading', { name: 'Sign in', exact: true }), BUDGET_MS, 'the sign-in page');
    console.log(`black hole, nothing saved: reached sign-in in ${Date.now() - started}ms`);
    await page.close();
  });
});
