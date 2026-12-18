import { devices, webkit, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { checkBigStepsHold, checkHoverHolds, checkKeysAndTypingMove, checkScrollUpHolds } from './item-scroll-checks';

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

  it.each([360, 412])('keeps it still too after each big step up, put back before paint and within 1px once settled at %ipx', async (width) => {
    const page = await browser.newPage({ ...devices['iPhone 13'], viewport: { width, height: 400 }, reducedMotion: 'reduce' });
    await checkBigStepsHold(page, width);
    await page.close();
  });

  it('does not move the list for a row the pointer rests on (#1166)', async () => {
    const page = await browser.newPage({ ...devices['iPhone 13'], viewport: { width: 412, height: 400 }, reducedMotion: 'reduce' });
    await checkHoverHolds(page);
    await page.close();
  });

  it('still brings an arrow key highlight into view, and typing starts the list at its top (review of #1237)', async () => {
    const page = await browser.newPage({ ...devices['iPhone 13'], viewport: { width: 412, height: 400 }, reducedMotion: 'reduce' });
    await checkKeysAndTypingMove(page);
    await page.close();
  });
});
