import { devices, webkit, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { checkBigStepsHold, checkScrollUpHolds } from './item-scroll-checks';

// The scroll check of item-list.layout.test.ts in Playwright's WebKit with the iPhone 13 descriptor (#1087 review, must-fix 1):
// WebKit has no scroll anchoring, so the list's own put back (ItemCombobox.tsx, issue #1072) is all that keeps the top row still.
// Only LAYOUT_WEBKIT=1 lets this file into a run (layout/vitest.config.ts), as CI does. This is a desktop WebKit build: it scrolls
// by script, not by a finger, so whether a written scrollTop stops a fling on an iPhone is still the check on a real phone.

let browser: Browser;

describe('the whole-list item picker in WebKit as an iPhone 13 (#1087 review)', () => {
  beforeAll(async () => {
    browser = await webkit.launch();
  });

  afterAll(async () => {
    await browser?.close();
  });

  it.each([360, 412])('keeps the top visible row still, within 1px, while climbing back up through rows not yet measured at %ipx', async (width) => {
    const page = await browser.newPage({ ...devices['iPhone 13'], viewport: { width, height: 400 }, reducedMotion: 'reduce' });
    await checkScrollUpHolds(page);
    await page.close();
  });

  // Issue #1166: five climbs of 12 steps, each step waiting up to 60 frames to settle, so this test has more than the 60s default.
  it.each([360, 412])('keeps it still too after each big step up, put back before paint and within 1px once settled, in five climbs at %ipx', async (width) => {
    const page = await browser.newPage({ ...devices['iPhone 13'], viewport: { width, height: 400 }, reducedMotion: 'reduce' });
    await checkBigStepsHold(page, width);
    await page.close();
  }, 120000);
});
