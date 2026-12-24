import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { webkit, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, it } from 'vitest';
import { DIST, DIST_NEXT, firstOnlineVisit, newPhone, openShop, SAVED_SALES } from './sw-shop';

// Temporary (#1519), taken out before the merge: the WebKit case that failed twice, round after round, each step with its own limit so
// that a hang names itself. Odd rounds wait for registration.update() as the failing test did, even rounds do not.
const ROUNDS = Number(process.env.LOOP_ROUNDS ?? 24);
const ARM = process.env.LOOP_ARM ?? 'app of this branch';
const KEY = 'loop-diary';
const buildOf = (dist: string) => (JSON.parse(readFileSync(join(dist, 'app-build.json'), 'utf8')) as { build: string }).build;
const within = <T,>(asked: Promise<T>, ms: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([asked, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no end in ${ms} ms`)), ms); })]).finally(() => clearTimeout(timer));
};
const said = (asked: Promise<unknown>) => within(asked, 5_000).then((v) => (typeof v === 'string' ? v : JSON.stringify(v)), (e: unknown) => String(e).split('\n')[0]);
const see = (page: Page, state: 'hidden' | 'visible', hours = 0) =>
  page.evaluate(([v, h]) => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + h * 3_600_000;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
    document.dispatchEvent(new Event('visibilitychange'));
  }, [state, hours] as [string, number]);
const diary = (context: BrowserContext) =>
  context.addInitScript((key) => {
    const note = (what: string) => {
      try {
        const line = `${new Date(performance.timeOrigin + performance.now()).toISOString().slice(14, 23)} ${what}${document.querySelector('.update-cover-on') ? ' cover' : ''}${document.querySelector('.toast') ? ' notice' : ''} claim=${sessionStorage.getItem('bms.staleReloadAt') ?? 'none'}`;
        sessionStorage.setItem(key, `${sessionStorage.getItem(key) ?? ''}${line}\n`);
      } catch {
        // No storage: no diary.
      }
    };
    (window as unknown as { note: typeof note }).note = note;
    note('page starts');
    for (const type of ['pageshow', 'pagehide', 'focus']) window.addEventListener(type, () => note(type));
    document.addEventListener('visibilitychange', () => note(`visibilitychange ${document.visibilityState}`));
    document.addEventListener('pointerdown', () => note('touch'));
    navigator.serviceWorker?.addEventListener('controllerchange', () => note('controllerchange'));
    navigator.serviceWorker?.addEventListener('message', (e) => note(`message ${JSON.stringify(e.data)}`));
    void navigator.serviceWorker?.ready.then((reg) => {
      const update = reg.update.bind(reg);
      let n = 0;
      // Every ask of the app and of the test, and how it ended.
      ServiceWorkerRegistration.prototype.update = function asked() {
        const mine = ++n;
        note(`update ${mine} asked`);
        const answer = update();
        answer.then(() => note(`update ${mine} answered`), (e: unknown) => note(`update ${mine} failed ${String(e)}`));
        return answer;
      };
      reg.addEventListener('updatefound', () => {
        const next = reg.installing;
        note('updatefound');
        next?.addEventListener('statechange', () => note(`new worker ${next.state}`));
      });
    });
  }, KEY);

let browser: Browser;
const results: string[] = [];
beforeAll(async () => {
  browser = await webkit.launch();
});
afterAll(async () => {
  const count: Record<string, number> = {};
  for (const r of results) count[r] = (count[r] ?? 0) + 1;
  console.log(`LOOP ${ARM}: ${JSON.stringify(count)}`);
  await said(browser.close());
});

it.each(Array.from({ length: ROUNDS }, (_, i) => i + 1))('round %s', async (n) => {
  const waits = n % 2 === 1;
  const from = Date.now();
  const shop = await openShop();
  const { context, page: first } = await newPhone(browser);
  await diary(context);
  let page: Page = first;
  let at = '';
  let since = 0;
  const step = async <T,>(what: string, ms: number, run: () => Promise<T>) => {
    at = what;
    return within(run(), ms);
  };
  const running = (build: string) => page.waitForFunction((b) => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') === b, build, { timeout: 45_000 });
  const figures = () => page.getByText(SAVED_SALES).first().waitFor({ timeout: 30_000 });
  const bad: string[] = [];
  try {
    await step('first visit', 60_000, () => firstOnlineVisit(first, shop));
    await step('first tab closed', 10_000, () => first.close());
    page = await step('second tab', 10_000, () => context.newPage());
    await step('second tab opened', 20_000, () => page.goto(`${shop.origin}/staff/retail/sales?from=link`, { waitUntil: 'commit' }));
    await step('figures', 20_000, figures);
    await step('touch', 5_000, () => page.mouse.click(5, 300));
    shop.root = DIST_NEXT;
    await step('first return', 10_000, async () => { await see(page, 'hidden'); await see(page, 'visible', 9); });
    await step('first release by itself', 20_000, () => running(buildOf(DIST_NEXT)));
    await step('figures of it', 20_000, figures);
    await step('second return and touch', 10_000, async () => { await see(page, 'hidden'); await see(page, 'visible', 9); await page.mouse.click(5, 300); });
    since = shop.served.length;
    shop.root = DIST;
    try {
      await step(waits ? 'update() waited for' : 'update() asked', 15_000, () => page.evaluate(async (wait) => {
        sessionStorage.removeItem('bms.staleReloadAt');
        const asked = navigator.serviceWorker.getRegistration().then((reg) => reg?.update());
        if (wait) await asked;
        else void asked.catch(() => undefined);
      }, waits));
    } catch (e) {
      bad.push(`${at}: ${String(e).split('\n')[0]}`);
    }
    await step('notice', 20_000, () => page.getByText('A new version is ready. It starts when you are not busy.').waitFor({ timeout: 45_000 }));
    await step('third return', 10_000, async () => { await see(page, 'hidden'); await see(page, 'visible'); });
    await step('second release', 15_000, () => running(buildOf(DIST)));
  } catch (e) {
    bad.push(`${at}: ${String(e).split('\n')[0]}`);
  }
  const ms = Date.now() - from;
  results.push(`${waits ? 'waits' : 'does not wait'}: ${bad.length ? bad.map((b) => b.split(':')[0]).join(' + ') : 'ok'}`);
  if (bad.length || ms > 30_000) {
    console.log(`LOOP ${ARM}, round ${n}, ${waits ? 'waits' : 'does not wait'}, ${ms} ms: ${bad.join(' | ') || 'slow'}
diary: ${await said(page.evaluate((key) => sessionStorage.getItem(key) ?? '', KEY))}
workers: ${await said(page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return `installing ${r?.installing?.state} waiting ${r?.waiting?.state} active ${r?.active?.state} controller ${navigator.serviceWorker.controller?.state}`; }))}
saved: ${await said(page.evaluate(async () => [await caches.keys(), await (await caches.match('/__bms-offline-ready'))?.json()]))}
builds: DIST ${buildOf(DIST)}, DIST_NEXT ${buildOf(DIST_NEXT)}, page ${await said(page.evaluate(() => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') ?? ''))}
served: ${shop.served.slice(since).filter((path) => !path.startsWith('/assets/')).join(' ')}`);
  }
  await said(context.close());
  await said(shop.stop());
}, 200_000);
