import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// The last slice of issue #1055 (ADR-154; FR-RET-114, NFR-OFF-16), in Chromium on a phone 412 wide (layout/offline-counts.html),
// on the real Count stock, New advance and Repay forms:
// 1. Count stock says before anything is counted that the count is kept on the phone; the difference is reviewed on the
//    phone and Save the count (48px, on the phone) keeps the whole count.
// 2. A new advance is kept, and a repayment of that very advance is made on the phone and kept, naming it.
// 3. Nothing reaches the server offline. Back online the count goes once, committed in one request, and the advance before
//    its repayment, each once, however often the outbox runs. The local server makes an advance once under its temporary id
//    and answers 404 (as the real server does) to a repayment naming one it has not made, so a wrong order fails the test.

let browser: Browser;
let api: Server;
let apiBase = '';
const posts: { path: string; key: string; body: string }[] = [];
/** The advances the server made: the temporary id and the real id. */
const made = new Map<string, string>();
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
      const repay = /^\/api\/v1\/retail\/advances\/([^/]+)\/repayments$/.exec(path);
      let answer: { status: number; body: unknown };
      if (answered.has(key)) {
        answer = answered.get(key) as { status: number; body: unknown };
      } else if (repay && !made.has(repay[1] ?? '')) {
        // An advance the server has not made is not found, never guessed.
        answer = { status: 404, body: { code: 'not_found', detail: 'Not found.' } };
      } else {
        if (path === '/api/v1/retail/advances' && parsed.client_ref) made.set(parsed.client_ref, `real-${made.size + 1}`);
        answer = { status: 201, body: { id: `rec-${answered.size + 1}`, status: 'committed', lines: [] } };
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
  await openLayout(page, 'layout/offline-counts.html', page.getByTestId('count-offline-before'));
  await page.route('**/api/**', (route) => route.continue({ url: `${apiBase}${new URL(route.request().url()).pathname}` }));
  return page;
}

const outbox = (page: Page) => page.evaluate(() => (window as unknown as { outbox: () => string[] }).outbox());

/** Count stock: 8 of the soap counted, the difference reviewed on the phone, the count kept. */
async function countOffline(page: Page) {
  const count = page.locator('#count');
  await count.getByRole('button', { name: /^Test Count Soap/ }).click();
  await count.getByLabel('Test Count Soap (pc)').fill('8');
  await count.getByRole('button', { name: 'Back to the list' }).click();
  await count.getByRole('button', { name: /^Review the count/ }).first().click();
  const anyway = count.getByRole('button', { name: 'Review the count anyway' });
  if (await anyway.count()) await anyway.click();
  await count.getByTestId('count-phone-review').waitFor();
  const save = count.getByRole('button', { name: 'Save the count', exact: true });
  const box = await save.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= WIDTH, 'Save the count on the phone').toBe(true);
  expect(box!.height, 'Save the count').toBeGreaterThanOrEqual(48);
  await save.click();
  await count.getByTestId('kept-on-phone').waitFor();
}

/** New advance from its draft, then a repayment of 10,000 of that advance, both kept on the phone. */
async function advanceAndRepay(page: Page) {
  await page.locator('#advance').getByRole('button', { name: 'Save advance' }).click();
  await page.locator('#advance').getByTestId('kept-on-phone').waitFor();
  const repay = page.locator('#repay');
  await repay.getByLabel('Advance being repaid').selectOption({ label: 'New advance on this phone, Test Owner 1055, owes UGX 30,000' });
  await repay.locator('#repay-amount').fill('10000');
  await repay.getByRole('button', { name: 'Save repayment' }).click();
  await repay.getByTestId('kept-on-phone').waitFor();
  await repay.getByTestId('waits-on').waitFor();
}

describe('the whole count and a repayment of a kept advance, offline (#1055, ADR-154)', () => {
  it('keeps the count, the advance and its repayment on the phone, and nothing reaches the server while offline', async () => {
    const page = await phone();
    await countOffline(page);
    await advanceAndRepay(page);
    expect(await outbox(page)).toEqual(['stocktake:queued', 'advance:queued', 'repayment:queued']);
    expect(posts).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    await page.close();
  });

  it('sends the count committed once, then the advance before its repayment, each once, when the phone is back online', async () => {
    const page = await phone();
    await countOffline(page);
    await advanceAndRepay(page);
    await page.evaluate(() => (window as unknown as { goOnline: () => Promise<void> }).goOnline());
    await page.evaluate(() => (window as unknown as { goOnline: () => Promise<void> }).goOnline());
    expect(posts.map((p) => p.path)).toEqual(['/api/v1/retail/stocktakes', '/api/v1/retail/advances', '/api/v1/retail/advances/k-adv-1055/repayments']);
    expect(JSON.parse(posts[0]?.body ?? '{}')).toMatchObject({ commit: true, lines: [{ product_id: 'p-1055', counted_qty: '8.000' }] });
    expect(new Set(posts.map((p) => p.key)).size).toBe(3);
    expect(await outbox(page)).toEqual(['stocktake:sent', 'advance:sent', 'repayment:sent']);
    await page.close();
  });
});
