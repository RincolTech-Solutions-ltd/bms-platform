import { webkit, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { checkChangedOnce, checkDiscardedOrNamed, checkEndedTab, checkOneTabTakesIt, checkOlderTabWipesTheMark, checkReloadKeepsIt, checkSentOrTakenOff, checkSettledSign, checkSharedEntry, checkSignOut, checkSignOutElsewhere } from './tab-work-checks';

// The checks of tab-work.layout.test.ts in Playwright's WebKit: the locks and the storage are the browser's own, and an
// iPhone's browsers are all WebKit. Only LAYOUT_WEBKIT=1 lets this file into a run (layout/vitest.config.ts), as CI does.

let browser: Browser;

describe('what a closed tab leaves in WebKit (#1734)', () => {
  beforeAll(async () => {
    browser = await webkit.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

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
