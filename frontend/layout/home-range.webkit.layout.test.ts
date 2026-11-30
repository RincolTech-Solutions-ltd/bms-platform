import { devices, webkit, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { checkHome } from './home-range-checks';

// The checks of home-range.layout.test.ts in Playwright's WebKit with the iPhone 13 descriptor, its width set to 360, 390 and
// 412 (issue #988). Only LAYOUT_WEBKIT=1 lets this file into a run (layout/vitest.config.ts), as CI does. This WebKit is a
// desktop build and draws no iOS date control; the iOS-safe rules of kit.css are plain rules since #988, not behind
// `@supports (-webkit-touch-callout: none)`, so they apply here as on an iPhone, and checkHome asserts they do. Neither proves
// the native iOS control; that is the check on a real iPhone on staging (#984).

let browser: Browser;

beforeAll(async () => {
  browser = await webkit.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe.each([360, 390, 412])('the Home range picker in WebKit as an iPhone 13 at %ipx (#988)', (width) => {
  it('opens Choose days in the shared sheet with From above To, an empty To clear of From', async () => {
    const page = await browser.newPage({ ...devices['iPhone 13'], viewport: { width, height: 800 } });
    await checkHome(page, width);
    await page.close();
  });
});
