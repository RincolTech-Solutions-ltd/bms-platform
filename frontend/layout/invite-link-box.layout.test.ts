import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { checkWarning } from './invite-link-box-checks';

// The invite link warning (issue #1112) in Chromium on a 412px phone, at the default and a large text setting, and on a 1280px
// laptop: the words and the expiry date read top to bottom inside the box, never as columns. The checks are in
// invite-link-box-checks.ts, shared with the WebKit run.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const SCREENS = [
  { width: 412, height: 915, font: 1, phone: true },
  { width: 412, height: 915, font: 1.5, phone: true },
  { width: 1280, height: 800, font: 1, phone: false },
];

for (const s of SCREENS) {
  describe(`the invite link warning at ${s.width}px, text ${s.font}x (#1112)`, () => {
    for (const kind of ['invited', 'reset']) {
      it(`${kind}: the words and the expiry date stack top to bottom inside the box`, async () => {
        const page = await browser.newPage({ viewport: { width: s.width, height: s.height }, hasTouch: s.phone, isMobile: s.phone });
        await checkWarning(page, s.width, kind, s.font);
        await page.close();
      });
    }
  });
}
