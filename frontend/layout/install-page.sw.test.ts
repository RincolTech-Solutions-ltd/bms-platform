import { chromium, devices, type Browser } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { me, openShop } from './sw-shop';

// The install page in the app as it is built and opened (issue #1520): the whole staff shell stands behind it, its menus and first
// steps too, which the page's own tests do without. The side menu, a dialog kept in the page while closed, once held it back for good.

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ args: ['--host-resolver-rules=MAP *.localhost 127.0.0.1'] });
});
afterAll(async () => {
  await browser?.close();
});

it('a phone browser is asked as Home opens, not on a list, and once that day', async () => {
  const shop = await openShop();
  const context = await browser.newContext({ ...devices['iPhone 14'] });
  await context.addInitScript((id) => {
    localStorage.setItem('bms.entry-location', 'no');
    // The shop has sold before: its first steps are done.
    localStorage.setItem(`bms.firstSale.${id}`, '1');
  }, me.user_id);
  const page = await context.newPage();
  const asked = page.getByTestId('install-page');

  await page.goto(`${shop.origin}/staff/retail/sales`);
  await page.getByText('1053 sales').first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2_000);
  expect(await asked.count()).toBe(0);

  await page.goto(`${shop.origin}/staff?start=main`);
  await asked.waitFor({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Carry on in the browser' }).click();
  await asked.waitFor({ state: 'detached' });
  await page.getByRole('heading', { name: 'Retail', level: 1 }).waitFor();
  // The page takes its own step off the history a moment after it is gone: an address opened in that same moment is called off.
  await expect.poll(() => page.evaluate(() => (window.history.state as { overlay?: number } | null)?.overlay ?? 0), { timeout: 10_000 }).toBe(0);

  await page.goto(`${shop.origin}/staff?start=main`);
  await page.getByRole('heading', { name: 'Retail', level: 1 }).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(3_000);
  expect(await asked.count()).toBe(0);
  await context.close();
  await shop.stop();
});
