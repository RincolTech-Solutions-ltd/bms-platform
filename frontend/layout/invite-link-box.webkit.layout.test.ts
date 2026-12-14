import { devices, webkit, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { checkWarning } from './invite-link-box-checks';

// The checks of invite-link-box.layout.test.ts in Playwright's WebKit with the iPhone 13 descriptor at 412px (issue #1112), at
// the default and a large text setting. Only LAYOUT_WEBKIT=1 lets this file into a run (layout/vitest.config.ts), as CI does.

let browser: Browser;

beforeAll(async () => {
  browser = await webkit.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe.each([1, 1.5])('the invite link warning in WebKit as an iPhone 13 at 412px, text %sx (#1112)', (font) => {
  it('reads top to bottom: the words and the expiry date stack inside the box', async () => {
    const page = await browser.newPage({ ...devices['iPhone 13'], viewport: { width: 412, height: 915 } });
    await checkWarning(page, 412, 'invited', font);
    await page.close();
  });
});
