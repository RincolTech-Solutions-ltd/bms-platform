import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// The second slice of issue #1055 (ADR-152; FR-RET-112, NFR-OFF-14) in Chromium on a phone 412 wide
// (layout/offline-entries-two.html), next to the offline suite of #1053 and #1056, on the real forms:
// 1. New advance, Repay, Change price and Record payment each say at the top, before anything is typed, that the entry is kept
//    on this phone; each is saved on the phone and nothing reaches the server while offline.
// 2. Back online, each is sent once, in the order it was made, under its own key, however often the outbox runs; the price
//    change carries the version it was made against (If-Match) and has no day; the others carry when they were made.
// 3. A price change the server refuses (409 version_conflict, the item changed since) is shown on the phone in plain words
//    with Fix, and never holds up the entries made after it.

let browser: Browser;
let api: Server;
let apiBase = '';
const posts: { path: string; key: string; ifMatch: string; body: string }[] = [];
const answered = new Map<string, { status: number; body: unknown }>();
/** The version the local server holds for the item: a price change made against another is refused. */
let version = 3;

beforeAll(async () => {
  browser = await chromium.launch();
  api = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0] ?? '';
      const key = String(req.headers['idempotency-key'] ?? '');
      const ifMatch = String(req.headers['if-match'] ?? '');
      posts.push({ path, key, ifMatch, body });
      let answer = answered.get(key);
      if (!answer) {
        answer = path.endsWith('/prices') && ifMatch !== `"${version}"`
          ? { status: 409, body: { code: 'version_conflict', detail: `The resource changed since it was read; the current version is ${version}.` } }
          : { status: 201, body: { id: `rec-${answered.size + 1}` } };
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
  answered.clear();
  version = 3;
});

const WIDTH = 412;

async function phone(): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  await openLayout(page, 'layout/offline-entries-two.html', page.locator('#advance [data-testid="offline-form-note"]'));
  await page.route('**/api/**', (route) => route.continue({ url: `${apiBase}${new URL(route.request().url()).pathname}` }));
  return page;
}

const outbox = (page: Page) => page.evaluate(() => (window as unknown as { outbox: () => string[] }).outbox());

/** The advance, the repayment, the price change and the sale payment, saved on the phone in that order. */
async function saveAll(page: Page) {
  for (const section of ['#advance', '#repay', '#price']) {
    await page.locator(`${section} [data-testid="offline-form-note"]`).waitFor();
  }
  await page.locator('#advance button[type="submit"]').click();
  await page.locator('#advance [data-testid="kept-on-phone"]').waitFor();
  await page.locator('#repay button[type="submit"]').click();
  await page.locator('#repay [data-testid="kept-on-phone"]').waitFor();
  await page.locator('#price-sell').fill('1800');
  await page.locator('#price-reason').fill('Test new price');
  await page.locator('#price button[type="submit"]').click();
  await page.locator('#price [data-testid="kept-on-phone"]').waitFor();
  await page.locator('#pay').getByRole('button', { name: 'Record payment' }).click();
  await page.locator('#pay [data-testid="offline-form-note"]').waitFor();
  await page.locator('#pay button[type="submit"]').click();
  await page.locator('#pay [data-testid="kept-on-phone"]').waitFor();
}

describe('payments, a price change and advances kept offline (#1055, second slice)', () => {
  it('says each is kept on the phone before it starts, keeps all four and sends nothing while offline', async () => {
    const page = await phone();
    await saveAll(page);
    expect(await outbox(page)).toEqual(['advance:queued', 'repayment:queued', 'price:queued', 'sale-payment:queued']);
    expect(posts).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    await page.close();
  });

  it('sends each once in the order made, the price with its If-Match and no day', async () => {
    const page = await phone();
    await saveAll(page);
    await page.evaluate(() => (window as unknown as { goOnline: () => Promise<void> }).goOnline());
    await page.evaluate(() => (window as unknown as { goOnline: () => Promise<void> }).goOnline());
    expect(posts.map((p) => p.path)).toEqual([
      '/api/v1/retail/advances',
      '/api/v1/retail/advances/a-1055/repayments',
      '/api/v1/retail/products/p-1055/prices',
      '/api/v1/retail/sales/s-1055/payments',
    ]);
    expect(posts.map((p) => p.key)).toEqual(['k-advance-1055', 'k-repayment-1055', expect.any(String), 'k-pay-1055']);
    expect(new Set(posts.map((p) => p.key)).size).toBe(4);
    expect(posts[2]?.ifMatch).toBe('"3"');
    expect(JSON.parse(posts[2]?.body ?? '{}')).not.toHaveProperty('offline');
    for (const i of [0, 1, 3]) expect(JSON.parse(posts[i]?.body ?? '{}')).toHaveProperty('offline.occurred_at');
    expect(await outbox(page)).toEqual(['advance:sent', 'repayment:sent', 'price:sent', 'sale-payment:sent']);
    await page.close();
  });

  it('shows a stale price change refused with Fix, and still sends what was made after it', async () => {
    const page = await phone();
    await saveAll(page);
    version = 4;
    await page.evaluate(() => (window as unknown as { goOnline: () => Promise<void> }).goOnline());
    expect(await outbox(page)).toEqual(['advance:sent', 'repayment:sent', 'price:failed', 'sale-payment:sent']);
    const price = page.locator('#price');
    await price.getByText(/The price of this item was changed after this change was made on the phone/).waitFor();
    await price.getByRole('button', { name: 'Fix' }).waitFor();
    // Sent again it would be refused again (fourth review of #1057): only Fix, on the price the server has now.
    expect(await price.getByRole('button', { name: 'Send again' }).count()).toBe(0);
    const box = await price.getByRole('button', { name: 'Fix' }).boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= WIDTH).toBe(true);
    await page.close();
  });
});
