import { readFileSync } from 'node:fs';
import { devices, webkit, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOSTS, checkHost, checkPhone } from './period-picker-checks';

/** Puts the iOS only rules on a page once it has drawn, after every stylesheet of the app, so they win at equal weight. */
const forceIos = async (page: Page) => {
  await page.addStyleTag({ content: iosRules() });
};

// The phone checks of period-picker.layout.test.ts in Playwright's WebKit with the iPhone 13 descriptor, its width set to 360,
// 390 and 412 (#971 review). Only LAYOUT_WEBKIT=1 lets this file into a run (layout/vitest.config.ts), as CI does; without it a
// run naming it finds no test file and fails. WebKit hangs on some Macs.
// This WebKit is a desktop build: it draws no iOS date control and does not match `@supports (-webkit-touch-callout: none)`, so
// the iOS only rules of kit.css are also measured with that block's rules put on the page without the @supports. Neither proves
// the native iOS control; that is the check on a real iPhone on staging.

let browser: Browser;

/** The rules inside kit.css's iOS only block of the sheet's date fields, read from the stylesheet so this check follows it. */
function iosRules(): string {
  const css = readFileSync(new URL('../src/app/ui/kit.css', import.meta.url), 'utf8');
  const block = [...css.matchAll(/@supports \(-webkit-touch-callout: none\) \{([\s\S]*?)\n\}/g)].find((m) => m[1]!.includes('.period-sheet-days'));
  if (!block) throw new Error('kit.css has no @supports (-webkit-touch-callout: none) block for .period-sheet-days');
  return block[1]!;
}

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

    it('holds with the iOS only rules forced on', async () => {
      const page = await browser.newPage(phone(width));
      await checkPhone(page, width, forceIos);
      expect(await page.locator('.sheet-body input[type="date"]').first().evaluate((el) => getComputedStyle(el).appearance), 'the iOS rules applied').toBe('none');
      await page.close();
    });

    it.each(['cash', 'expenses', 'analytics'])('holds on the %s screen with the iOS only rules forced on', async (host) => {
      const page = await browser.newPage(phone(width));
      await checkHost(page, width, host, forceIos);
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
