import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { webkit, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { DIST_NEXT, firstOnlineVisit, newPhone, openShop, SAVED_SALES } from './sw-shop';

// Temporary (#1519), taken out before the merge: does WebKit stop answering registration.update() when a page leaves with a question
// still open? First with a bare worker and no code of the app, then with the app itself on a line where sw.js answers slowly.
const within = <T,>(asked: Promise<T>, ms: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([asked, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('HUNG')), ms); })]).finally(() => clearTimeout(timer));
};
const said = (asked: Promise<unknown>, ms: number) => within(asked, ms).then((v) => (typeof v === 'string' ? v : 'ok'), (e: unknown) => String(e).split('\n')[0]!.slice(0, 80));
let browser: Browser;
const count: Record<string, Record<string, number>> = {};
const tally = (arm: string, result: string) => {
  const of = (count[arm] ??= {});
  of[result] = (of[result] ?? 0) + 1;
};
beforeAll(async () => {
  browser = await webkit.launch();
});
afterAll(async () => {
  for (const [arm, of] of Object.entries(count)) console.log(`LOOP ${arm}: ${JSON.stringify(of)}`);
  await said(browser.close(), 5_000);
});

const ask = (page: Page) => page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())!.update(); return 'answered'; });

const ARMS = ['no question open', 'open for 1.5 s, reload after 0.2 s', 'never answered, reload after 0.2 s', 'asked as the page hides'] as const;
describe.each(ARMS)('bare worker: %s', (arm) => {
  it.each(Array.from({ length: 10 }, (_, i) => i + 1))('round %s', async () => {
    let v = 1;
    let mode: 'fast' | 'slow' | 'never' = 'fast';
    const server = createServer((q, r) => {
      const js = q.url === '/sw.js';
      const answer = () => {
        r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html', 'cache-control': 'no-cache' });
        r.end(js ? `/*${v}*/self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',(e)=>e.waitUntil(self.clients.claim()));` : '<title>t</title>');
      };
      if (!js || mode === 'fast') return answer();
      if (mode === 'slow') setTimeout(answer, 1_500);
    });
    await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
    const url = `http://localhost:${(server.address() as AddressInfo).port}/`;
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(url);
    await page.evaluate(async () => { await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: 10_000 });
    if (arm.startsWith('open')) mode = 'slow';
    if (arm.startsWith('never')) mode = 'never';
    await page.evaluate((hides) => {
      const go = () => void navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => undefined);
      if (hides) void navigator.serviceWorker.getRegistration().then((r) => addEventListener('pagehide', () => void r?.update().catch(() => undefined)));
      else go();
    }, arm.startsWith('asked'));
    if (arm.startsWith('no')) await page.waitForTimeout(500);
    await page.waitForTimeout(200);
    await said(page.reload(), 10_000);
    mode = 'fast';
    v = 2;
    const first = await said(ask(page), 4_000);
    const results = [`at once ${first}`];
    if (first !== 'answered') {
      await page.waitForTimeout(3_000);
      results.push(`3 s later ${await said(ask(page), 3_000)}`);
      await said(page.reload(), 5_000);
      results.push(`after one more reload ${await said(ask(page), 3_000)}`);
      results.push(`register again ${await said(page.evaluate(async () => { await navigator.serviceWorker.register('/sw.js'); return 'answered'; }), 3_000)}`);
      results.push(`another address of the worker ${await said(page.evaluate(async () => { await navigator.serviceWorker.register('/sw.js?again'); return 'answered'; }), 3_000)}`);
      const second = await context.newPage();
      await said(second.goto(url), 5_000);
      await said(page.close(), 3_000);
      results.push(`in a new tab ${await said(ask(second), 3_000)}`);
    }
    tally(`bare worker, ${arm}`, results.join(', '));
    await said(context.close(), 3_000);
    server.closeAllConnections();
    server.close();
  }, 90_000);
});

const buildOf = (dist: string) => (JSON.parse(readFileSync(join(dist, 'app-build.json'), 'utf8')) as { build: string }).build;
const see = (page: Page, state: 'hidden' | 'visible', hours = 0) =>
  page.evaluate(([v, h]) => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + h * 3_600_000;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
    document.dispatchEvent(new Event('visibilitychange'));
  }, [state, hours] as [string, number]);

describe.each([['the app, sw.js takes 1.5 s', 1_500], ['the app, sw.js takes 6 s', 6_000]] as const)('%s', (arm, slow) => {
  it.each(Array.from({ length: 10 }, (_, i) => i + 1))('round %s', async () => {
    const shop = await openShop();
    const { context, page: first } = await newPhone(browser);
    await firstOnlineVisit(first, shop);
    await first.close();
    const page = await context.newPage();
    const results: string[] = [];
    const running = (build: string, ms: number) => page.waitForFunction((b) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === b, build, { timeout: ms });
    try {
      await page.goto(`${shop.origin}/staff/retail/sales?from=link`, { waitUntil: 'commit' });
      await page.getByText(SAVED_SALES).first().waitFor();
      await page.mouse.click(5, 300);
      // The person comes back, the app asks, the line is slow, and the page is loaded again before the answer is there.
      shop.slow = (path) => (path === '/sw.js' ? slow : 0);
      await see(page, 'hidden');
      await see(page, 'visible', 9);
      await page.waitForTimeout(200);
      results.push(`reload ${await said(page.reload(), 15_000)}`);
      await page.getByText(SAVED_SALES).first().waitFor();
      await page.mouse.click(5, 300);
      shop.slow = () => 0;
      shop.root = DIST_NEXT;
      await page.waitForTimeout(500);
      await page.evaluate(() => sessionStorage.removeItem('bms.staleReloadAt'));
      await see(page, 'hidden');
      await see(page, 'visible', 9);
      results.push(`the new version by itself ${await said(running(buildOf(DIST_NEXT), 12_000), 13_000)}`);
      if (!results[1]!.endsWith('ok')) {
        results.push(`asked ${await said(ask(page), 5_000)}`);
        const second = await context.newPage();
        await said(second.goto(`${shop.origin}/staff/retail/sales?from=link`), 15_000);
        results.push(`in a new tab ${await said(second.waitForFunction((b) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === b, buildOf(DIST_NEXT), { timeout: 12_000 }), 13_000)}`);
      }
    } catch (e) {
      results.push(String(e).split('\n')[0]!);
    }
    tally(arm, results.join(', '));
    await said(context.close(), 5_000);
    await said(shop.stop(), 5_000);
  }, 170_000);
});
