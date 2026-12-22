import { devices, webkit, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { openLayout } from './open';
import { checkGroupedHeading, checkScroll, open } from './stock-list-checks';

// The scroll of My stock's header in Playwright's WebKit with the iPhone 13 descriptor (issue #1395): sticky rows moved by a
// transform are where WebKit differs. Only LAYOUT_WEBKIT=1 lets this file into a run (layout/vitest.config.ts), as CI does. It is a
// desktop WebKit: a real iPhone's bounce and its own address bar stay a check by hand.

let browser: Browser;

describe('the list header of My stock in WebKit as an iPhone 13 (#1395)', () => {
  beforeAll(async () => {
    browser = await webkit.launch();
  });

  afterAll(async () => {
    await browser?.close();
  });

  it.each([[412, 915], [393, 760]])('slides away and comes back at %i by %i, and no line moves in the page', async (width, height) => {
    const page = await open(browser, { width, height }, 'shop=one', devices['iPhone 13']);
    await checkScroll(page, `WebKit, My stock at ${width} by ${height}`, { open: 7, scrolled: 9 });
    await page.close();
  });

  it.each([360, 412])('takes the heading of the groups with it at %ipx', async (width) => {
    const page = await browser.newPage({ ...devices['iPhone 13'], viewport: { width, height: 915 } });
    await openLayout(page, 'layout/stock-grouped.html?', page.locator('.sw-line'));
    await checkGroupedHeading(page, `WebKit, Grouped at ${width}px`);
    await page.close();
  });
});
