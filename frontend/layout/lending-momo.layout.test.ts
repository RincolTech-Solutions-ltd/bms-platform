import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// A lender's Check mobile money on a phone 412 wide (issue #1360, FR-SAV-09), at the default and a large font size: long names with
// no spaces, long receipt numbers and large amounts wrap inside the phone, every button, link and closed row is a 48px target, and
// Check stays at the bottom of the screen, full width, while the statement is pasted. The page is layout/lending-momo.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 412;
const HEIGHT = 915;

async function open(font: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, hasTouch: true, isMobile: true });
  return openLayout(page, `layout/lending-momo.html?font=${font}`, page.getByRole('button', { name: 'Check' }));
}

/** The elements of the screen whose box, or whose text, passes the right edge of the phone. */
const past = (page: Page) =>
  page.evaluate((width) => [...document.querySelectorAll<HTMLElement>('main *')]
    .filter((e) => e.getBoundingClientRect().right > width + 0.5 || (e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1))
    .map((e) => `${e.tagName}.${e.className}`), WIDTH);

/** The buttons, links and closed rows under 48px high or wide. */
const small = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll<HTMLElement>('main :is(button, a, summary)')]
    .map((e) => ({ words: e.textContent, box: e.getBoundingClientRect() }))
    .filter(({ box }) => box.height < 47.5 || box.width < 47.5)
    .map(({ words, box }) => `${words}: ${box.width} by ${box.height}`));

describe.each([1, 2])('Check mobile money for a lender at 412px, font scale %i (#1360)', (font) => {
  it('keeps every word inside the phone and every target 48px, before and after the check', async () => {
    const page = await open(font);
    try {
      const check = page.getByRole('button', { name: 'Check' });
      // An empty press says what to do under the box.
      await check.click();
      await page.getByText('Paste the statement or the payment messages first.').waitFor();
      await settle(page.locator('main'));
      expect(await past(page), 'inside the phone with the message').toEqual([]);

      await page.getByLabel(/Paste the MoMo or Airtel Money statement/).fill('You have received UGX 500');
      const bar = await check.boundingBox();
      expect((bar?.y ?? Infinity) + (bar?.height ?? 0), 'Check on the screen').toBeLessThanOrEqual(HEIGHT);
      expect(bar?.width ?? 0, 'Check full width').toBeGreaterThan(WIDTH * 0.8);

      await check.click();
      await page.getByTestId('lending-momo-unmatched').waitFor();
      await settle(page.locator('main'));
      expect(await page.locator('main summary').count(), 'the lines not read').toBe(2);
      expect(await past(page), 'inside the phone with the answer').toEqual([]);
      expect(await small(page), 'targets under 48px').toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    } finally {
      await page.close();
    }
  });
});
