import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// Records added with no network (issue #1055, ADR-153; FR-RET-113, NFR-OFF-15), in Chromium on a phone 412 wide
// (layout/offline-new-records.html), on the real Buy stock and Quick add forms:
// 1. Buy stock: a supplier added in the shared add sheet is kept on the phone and chosen at once; the delivery naming it is
//    saved on the phone.
// 2. Quick add: said before anything is typed that the item and its stock are kept; with its buying price and Stock I had
//    before using the app at one shop (issue #1161, ADR-174), the Quick add is saved on the phone.
// 3. Back online, the supplier reaches the server first, then the delivery and the Quick add in the order they were made, each
//    once, however often the outbox runs. The local server makes a supplier once under its temporary id and refuses (422, as
//    the real server refuses a supplier it does not know) a delivery naming a temporary id it has not made, so a wrong order
//    fails the test. The add sheet's button is 48px high and on the phone.

let browser: Browser;
let api: Server;
let apiBase = '';
/** Every request the server took: the path, the key, and the body. */
const posts: { path: string; key: string; body: string }[] = [];
/** The records the server made: the temporary id and the real id. */
const made = new Map<string, string>();
/** The answers already given under a key, as the server replays them. */
const answered = new Map<string, { status: number; body: unknown }>();

beforeAll(async () => {
  browser = await chromium.launch();
  api = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0] ?? '';
      const key = String(req.headers['idempotency-key'] ?? '');
      posts.push({ path, key, body });
      const parsed = JSON.parse(body || '{}') as { client_ref?: string; supplier_id?: string };
      let answer: { status: number; body: unknown };
      if (path === '/api/v1/retail/suppliers' && parsed.client_ref) {
        const again = made.has(parsed.client_ref);
        if (!again) made.set(parsed.client_ref, `real-${made.size + 1}`);
        answer = { status: again ? 200 : 201, body: { id: made.get(parsed.client_ref), name: 'Test Offline Depot 1055', active: true } };
      } else if (answered.has(key)) {
        answer = answered.get(key) as { status: number; body: unknown };
      } else if (path === '/api/v1/retail/purchases' && parsed.supplier_id && !made.has(parsed.supplier_id) && !parsed.supplier_id.startsWith('s')) {
        // A supplier the server has not made is refused, never guessed.
        answer = { status: 422, body: { code: 'validation_failed', detail: 'Check the fields.', errors: [{ field: 'supplier_id', message: 'No such supplier.' }] } };
      } else {
        answer = { status: 201, body: { id: `rec-${answered.size + 1}`, product_id: `rec-${answered.size + 1}`, item_made: true } };
        answered.set(key, answer);
      }
      res.writeHead(answer.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((done) => api.listen(0, '127.0.0.1', done));
  apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await browser?.close();
  await new Promise((done) => api?.close(done));
});

beforeEach(() => {
  posts.length = 0;
  made.clear();
  answered.clear();
});

const WIDTH = 412;

async function phone(): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  await openLayout(page, 'layout/offline-new-records.html', page.locator('#supplier-open'));
  // Only the outbox talks to /api here: every call goes on to the local server.
  await page.route('**/api/**', (route) => route.continue({ url: `${apiBase}${new URL(route.request().url()).pathname}` }));
  return page;
}

const outbox = (page: Page) => page.evaluate(() => (window as unknown as { outbox: () => string[] }).outbox());

/** Buy stock: an item from the picker, 4 of it, a new supplier added in the sheet, saved on the phone. */
async function buyFromANewSupplier(page: Page) {
  const branch = await page.evaluate(() => (window as unknown as { branch: string }).branch);
  await page.getByTestId('offline-form-note').waitFor();
  await page.locator('#restock-search-open').click();
  const screen = page.locator('.ip-screen');
  await screen.getByRole('option').first().click();
  await screen.waitFor({ state: 'detached' });
  await page.locator(`#q-0-${branch}`).fill('4');
  // Issue #1049: the shared data picker, whose last row is + Add a supplier.
  await page.locator('#supplier-open').click();
  await page.getByRole('option', { name: '+ Add a supplier' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add a supplier' });
  await sheet.getByLabel(/^Name of the new supplier/).fill('Test Offline Depot 1055');
  const add = sheet.getByRole('button', { name: 'Add supplier' });
  const box = await add.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= WIDTH, 'Add supplier on the phone').toBe(true);
  expect(box!.height, 'Add supplier').toBeGreaterThanOrEqual(48);
  await add.click();
  await sheet.waitFor({ state: 'detached' });
  expect(await page.locator('#supplier-open').textContent()).toBe('Test Offline Depot 1055');
  await page.locator('form').filter({ has: page.locator('#supplier-open') }).locator('button[type="submit"]').first().click();
  await page.getByTestId('kept-on-phone').first().waitFor();
}

/** Quick add: a new item, its buying price, how many there are at one shop as stock had before the app, saved on the phone. */
async function quickAdd(page: Page) {
  const branch = await page.evaluate(() => (window as unknown as { branch: string }).branch);
  await page.getByTestId('qa-offline-before').waitFor();
  await page.locator('#qa-category').click();
  await page.getByRole('listbox', { name: 'Categories' }).getByRole('option').first().click();
  await page.locator('#qa-name').fill('Test Offline Nylon 1055');
  // Issue #1161 (ADR-174): the buying price is typed on every add, and each shop has its own box.
  await page.locator('#qa-cost').fill('1200');
  await page.locator('#qa-sell').fill('2000');
  await page.locator(`#qa-qty-${branch}`).fill('3');
  // How is it paid? is Cash at first, which needs the internet; stock had before the app at one shop is what the phone keeps.
  await page.getByRole('radio', { name: 'Stock I had before using the app' }).click();
  await page.locator('form[aria-label="Quick add"]').getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForFunction(() => (window as unknown as { outbox: () => string[] }).outbox().some((s) => s.startsWith('quick-add:')));
}

describe('records added offline (#1055, ADR-153)', () => {
  it('keeps the supplier, the delivery and the Quick add on the phone, and nothing reaches the server while offline', async () => {
    const page = await phone();
    await buyFromANewSupplier(page);
    await quickAdd(page);
    expect(await outbox(page)).toEqual(['supplier:queued', 'purchase:queued', 'quick-add:queued']);
    expect(posts).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    await page.close();
  });

  it('sends the supplier first, then the delivery naming it and the Quick add, each once, when the phone is back online', async () => {
    const page = await phone();
    await buyFromANewSupplier(page);
    await quickAdd(page);
    await page.evaluate(() => (window as unknown as { goOnline: () => Promise<void> }).goOnline());
    await page.evaluate(() => (window as unknown as { goOnline: () => Promise<void> }).goOnline());
    expect(posts.map((p) => p.path)).toEqual(['/api/v1/retail/suppliers', '/api/v1/retail/purchases', '/api/v1/retail/quick-add']);
    const ref = [...made.keys()][0] ?? '';
    expect(made.size).toBe(1);
    // The delivery names the temporary id; the server records it against the supplier it became.
    expect(posts[1]?.body).toContain(`"supplier_id":"${ref}"`);
    expect(new Set(posts.map((p) => p.key)).size).toBe(3);
    expect(await outbox(page)).toEqual(['supplier:sent', 'purchase:sent', 'quick-add:sent']);
    await page.close();
  });
});
