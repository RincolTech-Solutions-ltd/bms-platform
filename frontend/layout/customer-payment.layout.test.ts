import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Record payment from a customer (issue #1510, ADR-232) in Chromium, light and dark, from a 320px phone with large text to 1920px:
// nothing runs past the side, every control is at least 48px high (the day by its row, a tick by its label, which are what a finger meets), and Save payment is on the first screen with its amount and never
// lies on the last thing of the page. The page is layout/shop-lists.html?page=customer-pay, under
// the app's own side menu; amounts-whole.layout.test.ts opens it in the whole app.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function checkForm(page: Page, height: number) {
  const save = page.locator('.action-bar .rt-primary');
  await save.waitFor();
  await settle(page.locator('.action-bar'));
  const bar = await page.locator('.action-bar').boundingBox();
  expect((bar?.y ?? 0) + (bar?.height ?? 0), 'the bar on the first screen').toBeLessThanOrEqual(height + 0.5);
  expect(await sideways(page), 'past the side').toBeLessThanOrEqual(0);
  const low = await page.locator('main :is(select, input:not([type="checkbox"]):not([type="date"]), .date-field-row, label:has(> input[type="checkbox"]), a.link-row, .action-bar button, [role="radio"])').evaluateAll((all) =>
    all.map((el) => ({ name: el.id || (el.textContent ?? ''), height: el.getBoundingClientRect().height })).filter((e) => e.height > 0 && e.height < 47.5));
  expect(low).toEqual([]);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await settle(page.locator('.action-bar'));
  const last = await page.locator('main form > :not(.action-bar)').last().boundingBox();
  const held = await page.locator('.action-bar').boundingBox();
  expect((last?.y ?? 0) + (last?.height ?? 0), 'the last line is clear of the bar').toBeLessThanOrEqual((held?.y ?? 0) + 0.5);
}

describe.each(['light', 'dark'] as const)('in %s', (theme) => {
  describe.each([[320, 700, 2], [390, 844, 1], [1366, 768, 1], [1920, 1080, 1]])('at %ipx by %i, text times %i', (width, height, font) => {
    const open = async (params: string) => {
      const page = await browser.newPage({ viewport: { width, height } });
      await openLayout(page, `layout/shop-lists.html?page=customer-pay&font=${font}${params}`, page.locator('.key-figure'));
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      return page;
    };

    it('takes a payment on account, and says which sales it pays', async () => {
      const page = await open('');
      await page.fill('#pay-amount', '5000000');
      await page.getByTestId('pay-preview').waitFor();
      expect(await page.locator('.action-bar .rt-primary').textContent()).toBe('Save payment UGX 5,000,000');
      expect(await page.locator('.key-figure').textContent()).toContain('All shops');
      await checkForm(page, height);
      await page.getByLabel('Choose which sales it pays').check();
      await page.getByTestId('pay-manual').waitFor();
      expect(await sideways(page), 'past the side').toBeLessThanOrEqual(0);
      await page.close();
    });

    it('asks which sale without customer accounts, then takes the payment on it', async () => {
      const page = await open('&access=none');
      const rows = page.getByRole('list', { name: 'Which sale is it for?' }).getByRole('button');
      await rows.first().waitFor();
      expect(await rows.count()).toBe(2);
      expect((await rows.first().boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(47.5);
      expect(await sideways(page), 'past the side').toBeLessThanOrEqual(0);
      await rows.first().click();
      await checkForm(page, height);
      await page.close();
    });
  });
});
