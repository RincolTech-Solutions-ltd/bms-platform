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
  Object.assign(process.env, { VITE_RETAIL_MOCK: '1', VITE_RETAIL_MOCK_CAPS: `${SHOP_CAPS},reports_by_levels` });
  server = await createServer({ configFile: false, root: process.cwd(), cacheDir: 'node_modules/.vite-layout-pics', plugins: [react(), helpCorpus()], appType: 'mpa', logLevel: 'error', optimizeDeps: { entries: ['layout/reports-open-pictures.html'] }, server: { port: 0, host: '127.0.0.1' } });
  await server.listen();
  await server.environments.client.depsOptimizer?.scanProcessing;
  browser = await chromium.launch();
  mkdirSync('layout-shots', { recursive: true });
}, 120_000);
afterAll(async () => { await browser?.close(); await server?.close(); });

const go = async (page: Page, path: string) => {
  await page.evaluate((to) => (window as unknown as { appRouter: { navigate: (o: { to: string }) => Promise<void> } }).appRouter.navigate({ to }), path);
  await page.waitForTimeout(1300);
};
const OTHERS = ['credit-sales', 'expenses', 'expenses-report', 'savings', 'banking', 'withdrawals', 'advances', 'restocks', 'usage-history', 'cash-summary', 'settings'];

describe.each(['light', 'dark'] as const)('pictures %s', (theme) => {
  it('draws every level of All sales and the first of the others', async () => {
    const page = await browser.newPage({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme: theme });
    page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
    // One shop chosen at the top, as on a phone in a shop: the shops must still come first.
    await page.clock.setFixedTime(new Date('2026-12-23T09:00:00Z'));
    const shot = (name: string) => page.screenshot({ path: `layout-shots/${theme}-${name}.png` });
    try {
      await page.goto(`${server.resolvedUrls?.local[0] ?? ''}layout/reports-open-pictures.html?history=browser`);
      await page.locator('main h1').first().waitFor({ timeout: 30_000 });
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      await go(page, '/staff/retail/sales');
      const skip = page.getByRole('button', { name: 'Skip the tour' });
      if (await skip.count()) { await skip.click(); await page.waitForTimeout(500); }
      for (const name of ['1-first', '2', '3', '4', '5', '6', '7', '8', '9', '10']) {
        await page.waitForTimeout(500);
        await shot(`sales-${name}`);
        const rows = page.locator('.rt-drill-list button.list-row');
        if (await rows.count() === 0) break;
        await rows.nth(Math.min(1, await rows.count() - 1)).click();
        await page.mouse.move(5, 500);
      }
      // The last step with more than one sale: every day, category and item of one salesperson.
      await go(page, '/staff/retail/banking');
      await go(page, '/staff/retail/sales');
      for (const at of [1, 1, 1, 1, 0, 0, 0]) { await page.locator('.rt-drill-list button.list-row').nth(at).click(); await page.waitForTimeout(500); }
      await shot('sales-end-many');
      await go(page, '/staff/retail/banking');
      await go(page, '/staff/retail/sales?view=profit');
      for (const name of ['1', '2', '3', '4', '5', '6', '7']) {
        await page.waitForTimeout(400);
        if (['1', '5', '7'].includes(name)) await shot(`profit-${name}`);
        const rows = page.locator('.rt-drill-list button.list-row');
        if (await rows.count() === 0) break;
        await rows.nth(Math.min(1, await rows.count() - 1)).click();
        await page.mouse.move(5, 500);
      }
      for (const other of OTHERS) {
        await go(page, `/staff/retail/${other}`);
        if (await skip.count()) { await skip.click(); await page.waitForTimeout(500); }
        if (other === 'settings') await page.getByText('How reports open').scrollIntoViewIfNeeded().catch(() => undefined);
        await shot(`other-${other}`);
      }
      await go(page, '/staff/retail/advances');
      await page.getByRole('button', { name: /: All advances$/ }).click();
      await page.getByRole('dialog').getByText('Repayments', { exact: true }).click();
      await page.waitForTimeout(900);
      await shot('other-repayments');
      await go(page, '/staff/retail/sales');
      await page.getByRole('button', { name: /^Group by: / }).click();
      await page.waitForTimeout(500);
      await shot('group-by');
      await page.getByRole('button', { name: 'Day by day', exact: true }).click();
      await page.waitForTimeout(900);
      await shot('day-by-day');
    } finally {
      await shot('9-end');
      await page.close();
    }
  }, 170_000);
});
