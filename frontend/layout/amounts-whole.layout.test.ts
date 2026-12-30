import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { helpCorpus } from '../vite.config';
import { checkButtons, checkRawDates, largeTextOffenders, offenders } from './amount-checks';
import { openLayout, settle } from './open';
import { SHOP_CAPS } from './shop-caps';

// Issue #1409 (docs/ui-rules.md rule 58): an amount never breaks over two lines. The whole shop runs here on the retail mock, and the
// test opens every list and report of the router, then one record of each kind those pages link to. On each it writes UGX 999,999,999
// over every amount drawn, the largest a shop here meets, and reads where the browser put it: on one line, and not past the edge of
// the phone (a table that scrolls inside its own box may run on). Every offender of the run is listed at once.
//
// Its own server, unlike the other layout pages (issue #717): the mock is switched on when the modules load, and the pages beside it
// need it off. The scan reads this one page, and the cache is its own, so neither server touches the other's.

let browser: Browser;
let server: ViteDevServer;
const MOCK = { VITE_RETAIL_MOCK: '1', VITE_RETAIL_MOCK_CAPS: SHOP_CAPS };

beforeAll(async () => {
  Object.assign(process.env, MOCK);
  server = await createServer({
    configFile: false,
    root: process.cwd(),
    cacheDir: 'node_modules/.vite-layout-mock',
    plugins: [react(), helpCorpus()],
    appType: 'mpa',
    logLevel: 'error',
    optimizeDeps: { entries: ['layout/every-page.html'] },
    server: { port: 0, host: '127.0.0.1' },
  });
  await server.listen();
  await server.environments.client.depsOptimizer?.scanProcessing;
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
  for (const key of Object.keys(MOCK)) delete process.env[key];
});

/** Every list and report page of the shop in the router: no record's own page and no form that needs one. */
const LISTS = [
  '/staff',
  '/staff/money',
  '/staff/retail',
  ...[...readFileSync('src/app/router.tsx', 'utf8').matchAll(/retailScreen\('([^'$]+)'/g)].map((m) => `/staff/retail${m[1]}`).filter((p) => p !== '/staff/retail/'),
];

const kindOf = (path: string) => path.split('/').map((part) => (/\d/.test(part) ? '*' : part)).join('/');

async function go(page: Page, path: string): Promise<void> {
  await page.evaluate((to) => (window as unknown as { appRouter: { navigate: (o: { to: string }) => Promise<void> } }).appRouter.navigate({ to }), path);
  // Until the page has its title and nothing on it still says it is loading; a page that keeps loading is read as it stands.
  await page
    .waitForFunction(() => document.querySelector('main h1') && !document.querySelector('main [aria-busy="true"], main .loading, main .skeleton'), undefined, { timeout: 8000 })
    .catch(() => undefined);
  await page.waitForTimeout(150);
}

describe.each([[412, 915], [360, 760]])('every amount of the shop at %s by %s', (width, height) => {
  it('stays on one line and on the phone, no button cuts its words and no day is written as 2026-12-29', async () => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
    // A Sunday: the shop sold 3 days ago and before, so early in a week Sales draws no day of it (issue #1627).
    await page.clock.setFixedTime(new Date('2026-12-27T09:00:00Z'));
    await page.goto(`${server.resolvedUrls?.local[0] ?? ''}layout/every-page.html`);
    await page.locator('main h1').first().waitFor({ timeout: 30_000 });
    const found: Record<string, string[]> = {};
    const kinds = new Set(LISTS.map(kindOf));
    const queue = [...LISTS];
    let seen = 0;
    let withAmounts = 0;
    for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
      await go(page, at);
      const r = await offenders(page);
      seen += r.seen;
      if (r.seen > 0) withAmounts += 1;
      // Issue #1774: read here too, since this walk opens every page of the shop.
      const bad = [...r.bad, ...(await page.evaluate(checkButtons)), ...(await page.evaluate(checkRawDates)), ...(width === 360 ? await largeTextOffenders(page) : [])];
      if (bad.length > 0) found[at] = bad;
      for (const link of r.links) {
        if (kinds.has(kindOf(link))) continue;
        kinds.add(kindOf(link));
        queue.push(link);
      }
    }
    await page.close();
    expect(found, JSON.stringify(found, null, 1)).toEqual({});
    // The walk really met the shop: many pages with amounts, not an empty shell.
    expect(withAmounts, 'pages with an amount').toBeGreaterThan(14);
    expect(seen, 'amounts read').toBeGreaterThan(120);
  }, 400_000);
});

// Issue #1506 (docs/ui-rules.md rule 6, ADR-229), read in the same real shop under the real side menu and tabs: the main button of a page
// is one blue button in the bar at the bottom of the window, as the page opens, whether the page is one line or many screens long.
const MAIN = [
  '/staff/retail/sale', '/staff/retail/restock', '/staff/retail/catalogue/products', '/staff/retail/quick-add', '/staff/retail/stocktake',
  '/staff/retail/expenses', '/staff/retail/expenses/new', '/staff/retail/banking', '/staff/retail/quotations', '/staff/retail/catalogue/categories',
];

describe.each([[390, 844], [1366, 768], [1920, 1080]])('the main button at %s by %s', (width, height) => {
  it('is one, whole and in the same place on every page, before any scroll', async () => {
    const phone = width < 720;
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone, isMobile: phone });
    await page.goto(`${server.resolvedUrls?.local[0] ?? ''}layout/every-page.html`);
    await page.locator('main h1').first().waitFor({ timeout: 30_000 });
    const wrong: string[] = [];
    const pay = await page.evaluate(() => (window as unknown as { payPage: () => Promise<string> }).payPage());
    for (const at of [...MAIN, pay]) {
      await go(page, at);
      await page.locator('.action-bar').first().waitFor({ timeout: 8000 }).catch(() => undefined);
      await settle(page.locator('main'));
      const seen = await page.evaluate(() => {
        const box = (el: Element) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        };
        const bars = [...document.querySelectorAll('.action-bar')];
        const main = document.querySelector('main') as HTMLElement;
        const over = document.querySelector('.tab-bar');
        const side = document.querySelector('.side-nav');
        return {
          bars: bars.map(box),
          blue: [...main.querySelectorAll('.rt-primary, .btn-primary')].filter((b) => b.getBoundingClientRect().height > 0).map((b) => ({ ...box(b), inBar: b.closest('.action-bar') !== null })),
          foot: over && over.getBoundingClientRect().height > 0 ? over.getBoundingClientRect().top : window.innerHeight,
          side: side ? side.getBoundingClientRect().right : 0,
          page: box(main),
          wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      const [bar] = seen.bars;
      const [button] = seen.blue;
      const say = (what: string) => wrong.push(`${at}: ${what}`);
      if (!bar || seen.bars.length !== 1) { say(`${seen.bars.length} bars`); continue; }
      if (!button || seen.blue.length !== 1) { say(`${seen.blue.length} blue buttons`); continue; }
      if (!button.inBar) say('the blue button is not in the bar');
      if (Math.abs(bar.bottom - seen.foot) > 1) say(`the bar ends at ${bar.bottom}, not at ${seen.foot}`);
      if (button.top < bar.top || button.bottom > seen.foot) say('the button is cut');
      if (Math.abs(button.right - seen.page.right) > 1) say(`the button ends at ${button.right}, the page at ${seen.page.right}`);
      if (bar.left < seen.side - 0.5) say('the bar covers the side menu');
      if (seen.wide > 0) say('the page scrolls sideways');
      // At the end of the page nothing of it is left under the bar.
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const under = await page.evaluate(() => {
        const top = document.querySelector('.action-bar')?.getBoundingClientRect().top ?? Infinity;
        return [...document.querySelectorAll('main *')].filter((el) => {
          const r = el.getBoundingClientRect();
          return r.height > 0 && r.width > 1 && r.bottom > top + 1 && !el.closest('.action-bar, .visually-hidden, [aria-live]');
        }).map((el) => `${el.tagName.toLowerCase()}.${el.className}`).slice(0, 3);
      });
      if (under.length > 0) say(`under the bar at the end: ${under.join(', ')}`);
    }
    await page.close();
    expect(wrong, wrong.join('\n')).toEqual([]);
  }, 120_000);
});

// The screens the retail mock has no figures for, each drawn from made-up figures by layout/totals-scope.html.
describe.each([[412, 915], [360, 760]])('amounts of the other screens at %s by %s', (width, height) => {
  it.each(['evening', 'collect', 'control', 'evaluation', 'owe', 'oweLate', 'shop', 'home', 'lending', 'margins', 'prices', 'returns', 'statement', 'products'])('%s keeps every amount whole', async (name) => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/totals-scope.html?page=${name}`, page.locator('main .amount, main .num, main .list-row-amount'));
    // The app's own font, not the wider one drawn while it loads.
    await settle(page.locator('main'));
    const r = await offenders(page);
    expect(r.seen, 'amounts read').toBeGreaterThan(0);
    expect([...r.bad, ...(width === 360 ? await largeTextOffenders(page) : [])]).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});

// Issue #1674: a form opened in a row of buttons shrinks with the phone, though it holds an amount; the row's other parts keep theirs whole.
describe.each([412, 360])('a form in a row at %s wide', (width) => {
  it('is no wider than the row', async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/totals-scope.html?page=evening', page.locator('main .amount, main .num, main .list-row-amount'));
    const r = await page.evaluate(() => {
      const row = document.createElement('div');
      row.className = 'rt-row';
      row.innerHTML = `<fieldset><legend>Change the items</legend><p>${'W'.repeat(80)}</p><p><span class="amount">UGX 999,999,999</span></p></fieldset>`;
      document.querySelector('main')?.append(row);
      const form = row.querySelector('fieldset') as HTMLElement;
      return { form: form.getBoundingClientRect().width, row: row.getBoundingClientRect().width };
    });
    expect(r.form).toBeLessThanOrEqual(r.row + 0.5);
    await page.close();
  });
});
