import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mockMe } from '../src/api/retail-mock';
import { openLayout } from './open';

// A cold start after one earlier online visit (issue #1032, ADR-146), in a real browser (layout/offline-start.html):
// (a) offline (every request rejects at once) and (b) a black hole (navigator.onLine stays true, every request is
// left unanswered). Both must reach the Sell screen and the saved Sales list within 10 seconds, and (b) must show
// the offline banner. HATS owner's own case was (b): a Chrome tab with mobile data off showing "connected" while
// nothing answers. Every id, name and amount below is invented.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const me = mockMe('sales');
const today = new Date().toISOString().slice(0, 10);
const RECEIPT = 'OFF-1032';
const BUDGET_MS = 10_000;

/** How much of BUDGET_MS is left since `started`, for a chain of waitFor calls to share one overall deadline.
 * Playwright reads a timeout of 0 as "never", so at least 1ms once the budget is spent: an instant failure, never a hang. */
function budgetLeft(started: number): () => number {
  return () => Math.max(1, BUDGET_MS - (Date.now() - started));
}

/** Opens the fixture once online, which saves the profile, the catalogue and the sale below to this device, then
 * returns the page for the test to reopen under whatever network condition it chooses. */
async function firstOnlineVisit(): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  // Playwright tries the most recently added matching route first, so the catch-all goes first here: it only ever
  // catches what the specific routes below it do not (offline-waiting and the like), since those are added after and
  // so are tried first. Scoped to the backend's own prefix, /api/v1/, never plain /api/: the page's own modules live
  // under src/api/, and a broader **/api/** glob would also catch those script requests, answering them with JSON
  // instead of JavaScript.
  await page.route('**/api/v1/**', (route) => route.fulfill({ status: 200, body: '{}' }));
  await page.route('**/api/v1/auth/refresh', (route) => route.fulfill({ json: { access_token: 'test-token-1032' } }));
  await page.route('**/api/v1/me', (route) => route.fulfill({ json: me }));
  await page.route('**/api/v1/retail/products**', (route) => route.fulfill({
    json: { items: [{ id: 'p1', code: 'TST-0001', description: 'Test item 1032', unit: 'piece', category: 'Test', sell_minor: 1000, active: true, qty: '10.000' }] },
  }));
  await page.route('**/api/v1/retail/sales**', (route) => route.fulfill({
    json: { items: [{ id: 'sale-1032', sale_no: RECEIPT, sale_date: today, total_minor: 5000 }] },
  }));
  await page.route('**/healthz', (route) => route.fulfill({ json: { status: 'UP' } }));
  await openLayout(page, 'layout/offline-start.html', page.getByTestId('sell-screen'));
  await page.getByText(RECEIPT).waitFor();
  // The kept reads write to the device SAVE_AFTER_MS (2 s) after the read lands; this clears it before reopening.
  await page.waitForTimeout(2500);
  return page;
}

describe('a cold start after one online visit (issue #1032)', () => {
  it('offline, every request rejecting at once: reaches Sell and the saved Sales list within 10 seconds', async () => {
    const page = await firstOnlineVisit();
    await page.addInitScript(() => Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => false }));
    // Scoped to /api/v1/ only: the reload must still load the app's own scripts normally (there is no service worker in
    // this harness), with just the backend calls rejecting.
    await page.route('**/api/v1/**', (route) => route.abort('internetdisconnected'));
    const started = Date.now();
    const left = budgetLeft(started);
    await page.reload();
    await page.getByTestId('sell-screen').waitFor({ timeout: left() });
    await page.getByText(RECEIPT).waitFor({ timeout: left() });
    console.log(`offline reopen: reached Sell and the saved Sales list in ${Date.now() - started}ms`);
    expect(await page.evaluate(() => (window as unknown as { wentToSignIn?: boolean }).wentToSignIn)).toBeUndefined();
    await page.close();
  });

  it('a black hole, navigator.onLine true and every request left unanswered: reaches Sell and the saved Sales list within 10 seconds, and shows the offline banner', async () => {
    const page = await firstOnlineVisit();
    // No navigator.onLine override: the device still says it is connected, as Hatibu's phone did. The handlers never
    // call fulfill, continue or abort, so every matching request is left pending for good: the black hole. Scoped to
    // /api/v1/ and the health ping only: the app's own scripts still load normally (there is no service worker here).
    await page.route('**/api/v1/**', () => {});
    await page.route('**/healthz', () => {});
    const started = Date.now();
    const left = budgetLeft(started);
    await page.reload();
    await page.getByTestId('sell-screen').waitFor({ timeout: left() });
    await page.getByText(RECEIPT).waitFor({ timeout: left() });
    console.log(`black hole reopen: reached Sell and the saved Sales list in ${Date.now() - started}ms`);
    expect(await page.evaluate(() => (window as unknown as { wentToSignIn?: boolean }).wentToSignIn)).toBeUndefined();
    // The same 10 second budget as reaching the screens: a two-miss rule slow enough to miss it is a regression.
    await page.locator('.offline-banner').waitFor({ timeout: left() });
    expect(await page.locator('.offline-banner').innerText()).toContain('You are offline');
    console.log(`black hole reopen: the offline banner showed at ${Date.now() - started}ms`);
    await page.close();
  });
});
