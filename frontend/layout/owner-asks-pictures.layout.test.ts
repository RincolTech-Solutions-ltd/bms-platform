import { mkdirSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { helpCorpus } from '../vite.config';
import { SHOP_CAPS } from './shop-caps';

let browser: Browser;
let server: ViteDevServer;
beforeAll(async () => {
  Object.assign(process.env, { VITE_RETAIL_MOCK: '1', VITE_RETAIL_MOCK_CAPS: SHOP_CAPS });
  server = await createServer({ configFile: false, root: process.cwd(), cacheDir: 'node_modules/.vite-layout-mock', plugins: [react(), helpCorpus()], appType: 'mpa', logLevel: 'error', optimizeDeps: { entries: ['layout/every-page.html'] }, server: { port: 0, host: '127.0.0.1' } });
  await server.listen();
  await server.environments.client.depsOptimizer?.scanProcessing;
  browser = await chromium.launch();
  mkdirSync('layout-shots', { recursive: true });
}, 120_000);
afterAll(async () => { await browser?.close(); await server?.close(); });

const go = async (page: Page, path: string) => {
  await page.evaluate((to) => (window as unknown as { appRouter: { navigate: (o: { to: string }) => Promise<void> } }).appRouter.navigate({ to }), path);
  await page.waitForTimeout(1200);
};

const SCREENS: [string, (page: Page, shot: (name: string) => Promise<unknown>) => Promise<void>][] = [
  ['correct', async (page, shot) => {
    await go(page, '/staff/retail/restocks');
    await page.locator('[data-tour="restocks-list"] button, [data-tour="restocks-list"] a').first().click();
    await page.waitForTimeout(600);
    await page.getByRole('button', { name: 'Correct this purchase' }).first().click();
    await page.getByRole('button', { name: 'Void only' }).scrollIntoViewIfNeeded();
    await shot('1-correct-a-purchase');
  }],
  ['write-off', async (page, shot) => {
    await go(page, '/staff/retail/credit-sales');
    const open = page.locator('main button, main a').filter({ hasText: /owes|UGX/ }).first();
    if (await open.count()) await open.click();
    await page.waitForTimeout(600);
    await page.getByRole('button', { name: /^Write off/ }).first().click();
    await page.waitForTimeout(400);
    await shot('2-write-off');
  }],
  ['change', async (page, shot) => {
    await go(page, '/staff/retail/stock');
    const change = page.getByRole('button', { name: /^Change/ });
    if (!await change.count()) await page.locator('[data-tour="stock-list"] button').first().click();
    await change.first().click();
    await page.waitForTimeout(800);
    await shot('3-change');
    const cost = page.getByLabel(/^Buying price/);
    await cost.fill('3200');
    await cost.scrollIntoViewIfNeeded();
    await shot('4-change-typed');
  }],
  ['prices', async (page, shot) => {
    await go(page, '/staff/retail/prices-and-stock');
    await shot('5-prices-and-stock');
    await page.getByRole('link', { name: 'Set the minimum profit' }).click();
    await page.waitForTimeout(1200);
    await shot('6-minimum-profit');
  }],
];

describe.each(['light', 'dark'] as const)('pictures %s', (theme) => {
  it.each(SCREENS)('draws %s', async (name, draw) => {
    const page = await browser.newPage({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, colorScheme: theme });
    const shot = (file: string) => page.screenshot({ path: `layout-shots/${file}-${theme}.png` });
    page.setDefaultTimeout(10_000);
    try {
      await page.goto(`${server.resolvedUrls?.local[0] ?? ''}layout/every-page.html`);
      await page.locator('main h1').first().waitFor({ timeout: 30_000 });
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      // Each page has its own tour: its Skip is pressed whenever it comes up.
      await page.addLocatorHandler(page.getByRole('button', { name: 'Skip the tour' }), (skip) => skip.click());
      await draw(page, shot);
    } finally {
      await shot(`9-end-${name}`);
      await page.close();
    }
  }, 90_000);
});
