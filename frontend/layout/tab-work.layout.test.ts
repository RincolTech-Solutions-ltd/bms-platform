import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';
import { checkEndedTab, checkOneTabTakesIt, checkOlderTabWipesTheMark, checkReloadKeepsIt, checkChangedOnce, checkDiscardedOrNamed, checkSentOrTakenOff, checkSettledSign, checkSharedEntry, checkSignOut, checkSignOutElsewhere } from './tab-work-checks';

// Issue #1734 (ADR-251) in Chromium: what a closed tab leaves to the next one, in real tabs, and the question of sign-out while a save has no
// answer on a phone 320 and 360 wide, light and dark, also with the large text setting. SHOTS=<folder> keeps a picture of each at 360.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

describe('what a closed tab leaves', () => {
  it('of several tabs that open at once, one takes it', () => checkOneTabTakesIt(browser, {}));
  it('of two tabs that share an entry and load again together, one keeps it', () => checkSharedEntry(browser, {}));
  it('a page load keeps it', () => checkReloadKeepsIt(browser, {}));
  it('after a sign-out it is there for the same person alone', () => checkSignOut(browser, {}));
  it('a tab that was ended does not bring back what another took over', () => checkEndedTab(browser, {}));
  it('a sign-out in one tab clears the plain drafts of the others', () => checkSignOutElsewhere(browser, {}));
  it('of two tabs one takes a refused entry off, and its sign stays until its time', () => checkSettledSign(browser, {}));
  it('a waiting entry is sent by one tab or taken off by another, never both', () => checkSentOrTakenOff(browser, {}));
  it('a new item discarded in one tab is never named by a sale that another tab keeps', () => checkDiscardedOrNamed(browser, {}));
  it('an entry changed in two tabs is saved once, in the place of the first', () => checkChangedOnce(browser, {}));
  it('an entry whose mark an older tab wiped is not recorded a second time', () => checkOlderTabWipesTheMark(browser, {}));
});

describe.each([320, 360])('the question of sign-out at %ipx', (width) => {
  it.each([
    ['alone', 1, ['Stay signed in', 'Sign out']],
    ['alone', 1.5, ['Stay signed in', 'Sign out']],
    ['both', 1, ['Sync now', 'Keep it and sign out', 'Cancel']],
    ['both', 1.5, ['Sync now', 'Keep it and sign out', 'Cancel']],
  ] as const)('%s, text %sx: inside the phone, every button 48px', async (ask, font, buttons) => {
    for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width, height: 740 }, hasTouch: true, isMobile: true });
      const dialog = page.getByTestId('sign-out-warning');
      await openLayout(page, `layout/tab-work.html?ask=${ask}&font=${font}&theme=${theme}`, dialog);
      await settle(dialog);
      expect(await page.locator('dialog[open]').count()).toBe(1);
      expect(await dialog.textContent()).toContain('A save has no answer yet');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      for (const name of buttons) {
        const box = await dialog.getByRole('button', { name, exact: true }).boundingBox();
        expect(box && box.height >= 48 && box.x >= 0 && box.x + box.width <= width, `${name} ${JSON.stringify(box)}`).toBe(true);
      }
      if (process.env.SHOTS && width === 360 && font === 1) await page.screenshot({ path: `${process.env.SHOTS}/sign-out-${ask}-${theme}.png` });
      await page.close();
    }
  });
});
