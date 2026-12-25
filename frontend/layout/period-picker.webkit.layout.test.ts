import { devices, webkit, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOSTS, checkHost } from './period-picker-checks';

// The phone checks of period-picker.layout.test.ts in Playwright's WebKit with the iPhone 13 descriptor, its width set to 360,
// 390 and 412 (#971 review). Only LAYOUT_WEBKIT=1 lets this file into a run (layout/vitest.config.ts), as CI does; without it a
// run naming it finds no test file and fails. WebKit hangs on some Macs.
// This WebKit is a desktop build: it draws no iOS date control and does not match `@supports (-webkit-touch-callout: none)`.
// Since issue #988 the iOS-safe rules of the shared date field (.date-field in kit.css) are plain rules for every browser, so
// they apply here without being forced on, and the checks below assert they do. Neither proves the native iOS control; that is
// the check on a real iPhone on staging (#984).

let browser: Browser;

describe('the days button in WebKit as an iPhone 13 (#971)', () => {
  beforeAll(async () => {
    browser = await webkit.launch();
  });

  afterAll(async () => {
    await browser?.close();
  });

  const phone = (width: number) => ({ ...devices['iPhone 13'], viewport: { width, height: 800 } });

  describe.each([360, 390, 412])('at %ipx', (width) => {
    it.each(HOSTS)('stands whole on the %s page, with the iOS-safe date field rules applied', async (host) => {
      const page = await browser.newPage(phone(width));
      await checkHost(page, width, host);
      expect(await page.locator('.sheet-body input[type="date"]').first().evaluate((el) => getComputedStyle(el).appearance), 'the iOS rules applied').toBe('none');
      await page.close();
    });
  });
});
