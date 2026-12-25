import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { HOSTS, checkHost } from './period-picker-checks';

// The one days button (issues #971 and #1507, ADR-230) in Chromium, on real pages, on phones and laptops: beside the title or whole
// under it, with the page's icon buttons, every target 48px and 8px apart and nothing past the screen; its choices whole; and the
// Choose the days sheet with From above To, each the full width of the sheet. The page is layout/period-picker.html. The checks live
// in period-picker-checks.ts; period-picker.webkit.layout.test.ts runs the phone ones in WebKit (opt in).

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const phone = (width: number) => ({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });

describe.each([360, 390, 412, 719])('the days button at %ipx', (width) => {
  it.each(HOSTS)('stands whole beside or under the title on the %s page', async (host) => {
    const page = await browser.newPage(phone(width));
    await checkHost(page, width, host);
    await page.close();
  });
});

describe('the days button at 320px with large text', () => {
  it.each(HOSTS)('stands whole on the %s page', async (host) => {
    const page = await browser.newPage(phone(320));
    await checkHost(page, 320, host, 150);
    await page.close();
  });
});

describe.each([720, 1366, 1920])('the days button at %ipx', (width) => {
  it.each(['alone', 'expenses', 'usage'])('stands beside the title on the %s page', async (host) => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await checkHost(page, width, host);
    await page.close();
  });
});
