import { devices, webkit, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOSTS, checkHost, checkPhone } from './period-picker-checks';

// The phone checks of period-picker.layout.test.ts in Playwright's WebKit with the iPhone 13 descriptor, its width set to 360,
// 390 and 412 (#971 review). Only LAYOUT_WEBKIT=1 lets this file into a run (layout/vitest.config.ts), as CI does; without it a
// run naming it finds no test file and fails. WebKit hangs on some Macs.
// This WebKit is a desktop build: it draws no iOS date control and does not match `@supports (-webkit-touch-callout: none)`.
// Since issue #988 the iOS-safe rules of the shared date field (.date-field in kit.css) are plain rules for every browser, so
// they apply here without being forced on, and the checks below assert they do. Neither proves the native iOS control; that is
// the check on a real iPhone on staging (#984).

let browser: Browser;

describe('the period picker in WebKit as an iPhone 13 (#971)', () => {
  beforeAll(async () => {
    browser = await webkit.launch();
  });

  afterAll(async () => {
    await browser?.close();
  });

  const phone = (width: number) => ({ ...devices['iPhone 13'], viewport: { width, height: 800 } });

  describe.each([360, 390, 412])('at %ipx', (width) => {
    it('keeps the periods 48px and 8px apart, and stacks From and To inside the sheet', async () => {
      const page = await browser.newPage(phone(width));
      await checkPhone(page, width);
      console.info(`webkit at ${width}px: @supports (-webkit-touch-callout: none) is ${await page.evaluate(() => CSS.supports('-webkit-touch-callout', 'none'))}`);
      await page.close();
    });

    it('holds with the iOS-safe date field rules applied', async () => {
      const page = await browser.newPage(phone(width));
      await checkPhone(page, width);
      expect(await page.locator('.sheet-body input[type="date"]').first().evaluate((el) => getComputedStyle(el).appearance), 'the iOS rules applied').toBe('none');
      await page.close();
    });

    it.each(['cash', 'expenses', 'analytics'])('holds on the %s screen with the iOS-safe date field rules applied', async (host) => {
      const page = await browser.newPage(phone(width));
      await checkHost(page, width, host);
      expect(await page.locator('.sheet-body input[type="date"]').first().evaluate((el) => getComputedStyle(el).appearance), 'the iOS rules applied').toBe('none');
      await page.close();
    });

    it.each(HOSTS)('keeps the periods 48px and 8px apart in the %s host', async (host) => {
      const page = await browser.newPage(phone(width));
      await checkHost(page, width, host);
      await page.close();
    });
  });
});
