import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// An item added with no network, sold and bought before the phone is back online (issue #1055, ADR-151; FR-RET-111,
// NFR-OFF-13), in Chromium on a phone 412 wide (layout/offline-new-item.html), on the real Record a sale and Buy stock forms:
// 1. Sell: Not in the list? Add it here keeps the new item on the phone and puts it on the sale; the sale is saved on the phone.
// 2. Buy stock: the item picker finds the new item at once and a delivery of it is saved on the phone.
// 3. Back online, the item reaches the server first, then the sale and the delivery in the order they were made, each once,
//    however often the outbox runs. The local server makes the item once under its temporary id and refuses (422
//    new_item_not_recorded, as the real server does) a sale or a delivery that names a temporary id it has not made, so a
//    wrong order fails the test. The new item's form and its offline note fit the phone, its buttons 48px high.

let browser: Browser;
let api: Server;
let apiBase = '';
/** Every request the server took: the method, the path, the key, and the body. */
const posts: { path: string; key: string; body: string }[] = [];
/** The items the server made: the temporary id and the real id. */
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
      const parsed = JSON.parse(body || '{}') as { client_ref?: string };
      let answer: { status: number; body: unknown };
      if (path === '/api/v1/retail/products' && parsed.client_ref) {
        const again = made.has(parsed.client_ref);
        if (!again) made.set(parsed.client_ref, `real-${made.size + 1}`);
        answer = { status: again ? 200 : 201, body: { id: made.get(parsed.client_ref), code: 'TST-0001', description: 'Test Offline Soap' } };
      } else if (answered.has(key)) {
        answer = answered.get(key) as { status: number; body: unknown };
      } else {
        // A temporary id is a UUID the phone made; one the server has not made yet is refused, never guessed.
        const ids = body.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [];
        const unknown = ids.filter((id) => body.includes(`"product_id":"${id}"`) && !made.has(id));
        answer = unknown.length > 0
          ? { status: 422, body: { code: 'validation_failed', detail: 'Check the fields.', errors: [{ field: 'lines', code: 'new_item_not_recorded', message: 'This uses an item added on the phone that is not recorded yet.' }] } }
          : { status: 201, body: { id: `rec-${answered.size + 1}`, sale_no: 'RS-0001' } };
        if (answer.status === 201) answered.set(key, answer);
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
  await openLayout(page, 'layout/offline-new-item.html', page.locator('#sale-new-open'));
  // Only the outbox talks to /api here: every call goes on to the local server.
  await page.route('**/api/**', (route) => route.continue({ url: `${apiBase}${new URL(route.request().url()).pathname}` }));
  return page;
}

async function fitsAndTall(page: Page, name: string) {
  const box = await page.getByRole('button', { name }).first().boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= WIDTH, name).toBe(true);
  expect(box!.height, name).toBeGreaterThanOrEqual(48);
}

/** Sell: Not in the list? Add it here, filled and saved, then the sale saved on the phone. */
async function addAndSell(page: Page) {
  await page.locator('#sale-new-open').click();
  const form = page.locator('#sale-new-form');
  await form.getByTestId('sale-new-kept-note').waitFor();
  await fitsAndTall(page, 'Save the item');
  await page.locator('#sale-new-category').click();
  await page.getByRole('listbox', { name: 'Categories' }).getByRole('option').first().click();
  await page.locator('#sale-new-description').fill('Test Offline Soap');
  await page.locator('#sale-new-unit').selectOption({ index: 1 });
  if (await page.locator('#sale-new-cost').count()) await page.locator('#sale-new-cost').fill('1000');
  await page.locator('#sale-new-sell').fill('1500');
  await form.getByRole('button', { name: 'Save the item' }).click();
  await form.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: /^Save on this phone/ }).click();
  // The form hands the kept sale to its screen (onQueued), which this page does not draw: the outbox holds it.
  await page.waitForFunction(() => (window as unknown as { outbox: () => string[] }).outbox().some((s) => s.startsWith('sale:')));
}

/** Buy stock: the new item from the picker, 6 of it, the supplier last, saved on the phone. */
async function buyIt(page: Page) {
  const branch = await page.evaluate(() => (window as unknown as { branch: string }).branch);
  await page.locator('#restock-search-open').click();
  const screen = page.locator('.ip-screen');
  await screen.getByRole('combobox').fill('Test Offline Soap');
  await screen.getByRole('option', { name: /^Test Offline Soap/ }).first().click();
  await screen.waitFor({ state: 'detached' });
  await page.locator(`#q-0-${branch}`).fill('6');
  // Issue #1049: the supplier is the shared data picker.
  await page.locator('#supplier-open').click();
  await page.getByRole('option', { name: 'Test Supplier Offline 1055' }).click();
  await page.locator('form').filter({ has: page.locator('#supplier-open') }).locator('button[type="submit"]').first().click();
  await page.getByTestId('kept-on-phone').waitFor();
}

describe('an item added offline, sold and bought offline (#1055)', () => {
  it('keeps the new item, the sale and the delivery on the phone, and nothing reaches the server while offline', async () => {
    const page = await phone();
    await addAndSell(page);
    await buyIt(page);
    expect(await page.evaluate(() => (window as unknown as { outbox: () => string[] }).outbox())).toEqual(['item:queued', 'sale:queued', 'purchase:queued']);
    expect(posts).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    await page.close();
  });

  it('sends the item first, then the sale and the delivery, each once, when the phone is back online', async () => {
    const page = await phone();
    await addAndSell(page);
    await buyIt(page);
    await page.evaluate(() => (window as unknown as { goOnline: () => Promise<void> }).goOnline());
    await page.evaluate(() => (window as unknown as { goOnline: () => Promise<void> }).goOnline());
    expect(posts.map((p) => p.path)).toEqual(['/api/v1/retail/products', '/api/v1/retail/sales', '/api/v1/retail/purchases']);
    const ref = [...made.keys()][0] ?? '';
    expect(made.size).toBe(1);
    // The sale and the delivery name the temporary id; the server records them against the item it became.
    expect(posts[1]?.body).toContain(`"product_id":"${ref}"`);
    expect(posts[2]?.body).toContain(`"product_id":"${ref}"`);
    expect(new Set(posts.map((p) => p.key)).size).toBe(3);
    expect(await page.evaluate(() => (window as unknown as { outbox: () => string[] }).outbox())).toEqual(['item:sent', 'sale:sent', 'purchase:sent']);
    await page.close();
  });
});
