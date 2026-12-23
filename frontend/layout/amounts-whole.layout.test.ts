import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { helpCorpus } from '../vite.config';
import { largeTextOffenders, offenders } from './amount-checks';
import { openLayout, settle } from './open';

// Issue #1409 (docs/ui-rules.md rule 58): an amount never breaks over two lines. The whole shop runs here on the retail mock, and the
// test opens every list and report of the router, then one record of each kind those pages link to. On each it writes UGX 999,999,999
// over every amount drawn, the largest a shop here meets, and reads where the browser put it: on one line, and not past the edge of
// the phone (a table that scrolls inside its own box may run on). Every offender of the run is listed at once.
//
// Its own server, unlike the other layout pages (issue #717): the mock is switched on when the modules load, and the pages beside it
// need it off. The scan reads this one page, and the cache is its own, so neither server touches the other's.

let browser: Browser;
let server: ViteDevServer;
const MOCK = { VITE_RETAIL_MOCK: '1', VITE_RETAIL_MOCK_CAPS: 'units,price_lists,customer_accounts,documents,purchasing,returns,orders,branch_roles,transfer_receipt' };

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
  it('stays on one line and on the phone', async () => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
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
      const bad = [...r.bad, ...(width === 360 ? await largeTextOffenders(page) : [])];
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

// The screens the retail mock has no figures for, each drawn from made-up figures by layout/totals-scope.html.
describe.each([[412, 915], [360, 760]])('amounts of the other screens at %s by %s', (width, height) => {
  it.each(['evening', 'collect', 'control', 'evaluation', 'owe', 'oweLate', 'shop', 'home', 'lending', 'margins', 'prices', 'returns', 'statement', 'products'])('%s keeps every amount whole', async (name) => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/totals-scope.html?page=${name}`, page.locator('main .amount, main .num'));
    // The app's own font, not the wider one drawn while it loads.
    await settle(page.locator('main'));
    const r = await offenders(page);
    expect(r.seen, 'amounts read').toBeGreaterThan(0);
    expect([...r.bad, ...(width === 360 ? await largeTextOffenders(page) : [])]).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});
