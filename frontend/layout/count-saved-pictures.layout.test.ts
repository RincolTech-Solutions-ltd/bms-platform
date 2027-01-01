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

describe.each(['light', 'dark'] as const)('pictures %s', (theme) => {
  it('draws the sheet somebody comes back to', async () => {
    const page = await browser.newPage({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, colorScheme: theme });
    const shot = (name: string) => page.screenshot({ path: `layout-shots/${name}-${theme}.png` });
    try {
      await page.goto(`${server.resolvedUrls?.local[0] ?? ''}layout/every-page.html`);
      await page.locator('main h1').first().waitFor({ timeout: 30_000 });
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      await go(page, '/staff/retail/stocktake');
      const skip = page.getByRole('button', { name: 'Skip the tour' });
      if (await skip.count()) await skip.click();
      await page.waitForTimeout(500);
      await shot('1-sheet');
      const rows = page.locator('[data-testid="count-lists"] button.list-row');
      await rows.first().click();
      await page.waitForTimeout(400);
      const fields = page.locator('[data-testid="count-alone"] input');
      for (let i = 0; i < await fields.count(); i++) if (await fields.nth(i).isVisible() && ['text', 'number', 'tel'].includes(await fields.nth(i).getAttribute('type') ?? 'text')) await fields.nth(i).fill('3');
      await shot('2-one');
      const ok = page.getByRole('button', { name: 'Confirm', exact: true });
      if (await ok.count()) await ok.first().click();
      await page.getByRole('button', { name: 'Back to the list' }).click();
      await page.getByRole('button', { name: /^Review the count \(/ }).click();
      await page.waitForTimeout(500);
      if (await ok.count()) { await ok.first().click(); await page.getByRole('button', { name: /^Review the count \(/ }).click(); }
      const anyway = page.getByRole('button', { name: 'Review the count anyway' });
      if (await anyway.count()) await anyway.click();
      await page.waitForTimeout(800);
      for (const box of await page.locator('main input[type="checkbox"]').all()) await box.check();
      await shot('3-review');
      await page.evaluate(() => {
        const w = window as unknown as { shopApi: { commitStocktake: (...a: unknown[]) => Promise<unknown> }; letGo: () => void };
        const real = w.shopApi.commitStocktake;
        const open = new Promise<void>((done) => { w.letGo = done; });
        w.shopApi.commitStocktake = async (...a) => { await open; return real(...a); };
      });
      await page.getByRole('button', { name: 'Save the count', exact: true }).click();
      await page.waitForTimeout(300);
      await go(page, '/staff/more');
      await go(page, '/staff/retail/stocktake');
      await shot('4-still-saving');
      await page.evaluate(() => (window as unknown as { letGo: () => void }).letGo());
      await page.waitForTimeout(900);
      await shot('5-left-the-page');
    } finally {
      await shot('9-end');
      await page.close();
    }
  }, 90_000);
});
