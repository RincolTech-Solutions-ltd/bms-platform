import { readFileSync } from 'node:fs';
import { devices, webkit, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOSTS, checkHost, checkPhone } from './period-picker-checks';

// The phone checks of period-picker.layout.test.ts in Playwright's WebKit with the iPhone 13 descriptor, its width set to 360,
// 390 and 412 (#971 review). Opt in, where WebKit runs (it hangs on some Macs): LAYOUT_WEBKIT=1 npm run test:layout.
// This WebKit is a desktop build: it draws no iOS date control and does not match `@supports (-webkit-touch-callout: none)`, so
// the iOS only rules of kit.css are also measured with that block's rules put on the page without the @supports. Neither proves
// the native iOS control; that is the check on a real iPhone on staging.

const ON = process.env.LAYOUT_WEBKIT === '1';
let browser: Browser;

/** The rules inside kit.css's iOS only block, read from the stylesheet so this check follows it. */
function iosRules(): string {
  const css = readFileSync(new URL('../src/app/ui/kit.css', import.meta.url), 'utf8');
  const block = /@supports \(-webkit-touch-callout: none\) \{([\s\S]*?)\n\}/.exec(css);
  if (!block) throw new Error('kit.css has no @supports (-webkit-touch-callout: none) block');
  return block[1]!;
}

describe.skipIf(!ON)('the period picker in WebKit as an iPhone 13 (#971)', () => {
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
      await page.addInitScript((rules) => {
        document.addEventListener('DOMContentLoaded', () => {
          const style = document.createElement('style');
          style.textContent = rules;
          document.head.append(style);
        });
      }, iosRules());
      await checkPhone(page, width);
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
