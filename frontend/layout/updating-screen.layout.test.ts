import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The update screen (issue #1594, docs/ui-rules.md rule 32) in Chromium at 320 and 390 wide, at the default and a large text setting, light
// and dark: every word and the button inside the phone, the bar as long as the share says, and the icon and the title where the plain cover
// of #1519 has them, so the change from one to the other does not jump. The page is layout/updating-screen.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const open = async (query: string, width = 320, still = false) => {
  const page = await browser.newPage({ viewport: { width, height: 640 }, hasTouch: true, isMobile: true, reducedMotion: still ? 'reduce' : 'no-preference' });
  await openLayout(page, `layout/updating-screen.html?${query}`, page.locator('.update-cover'));
  await settle(page.locator('.update-cover img'));
  return page;
};
const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} is not on the page`);
  return found;
};
/** How much of the bar is filled, 0 to 1. */
const filled = (page: Page) =>
  page.locator('.update-bar').evaluate((el) => {
    const all = el.getBoundingClientRect();
    const fill = el.querySelector('.update-bar-fill')!.getBoundingClientRect();
    return (fill.right - all.left) / all.width;
  });

const STATES = [
  { name: 'a share', query: 'saved=8', words: ['Updating the app', '40%'] },
  { name: 'no share yet', query: 'state=getting', words: ['Updating the app'] },
  { name: 'everything saved', query: 'saved=20', words: ['Updating the app', 'Opening the new version'] },
  { name: 'offline', query: 'state=offline&saved=8', words: ['No internet. The update goes on when the internet is back.'] },
  { name: 'failed', query: 'state=failed', words: ['The app could not finish updating', 'Try again'] },
  { name: 'failed again', query: 'state=vain&saved=8', words: ['Close the browser fully, then open it again to finish the update.', 'Try again'] },
  { name: 'failed again, with a draft', query: 'state=vain&saved=8&draft', words: ['It will be lost if you close the browser.', 'Close the browser fully', 'Try again'] },
];

for (const width of [320, 390]) {
  for (const font of [1, 1.6]) {
    describe(`the update screen at ${width}px, text ${font}x (#1594)`, () => {
      it.each(STATES)('$name: everything inside the phone', async ({ query, words }) => {
        for (const theme of ['light', 'dark']) {
          const page = await open(`${query}&font=${font}&theme=${theme}`, width);
          for (const text of words) {
            const seen = page.locator('.update-cover :is(p, button):not(.visually-hidden)').filter({ hasText: text }).first();
            await seen.waitFor();
            const at = (await seen.boundingBox())!;
            expect(at.x, text).toBeGreaterThanOrEqual(0);
            expect(at.x + at.width, text).toBeLessThanOrEqual(width);
            expect(at.y + at.height, text).toBeLessThanOrEqual(640);
          }
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
          await page.close();
        }
      });
    });
  }
}

it('the bar is as long as the share, and has no fill but the moving light while there is none', async () => {
  const some = await open('saved=8');
  await some.getByText('40%').waitFor();
  await settle(some.locator('.update-bar-fill'));
  expect(await filled(some)).toBeCloseTo(0.4, 1);
  await some.close();
  const none = await open('state=getting');
  const look = (page: Page) => page.locator('.update-bar-fill').evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el, '::after').animationName, getComputedStyle(el, '::after').animationIterationCount]);
  expect(await look(none)).toEqual(['rgba(0, 0, 0, 0)', 'update-bar-run', 'infinite']);
  await none.close();
  // Reduced motion: nothing travels, and it still shows that it works.
  const calm = await open('state=getting', 320, true);
  expect(await look(calm)).toEqual(['rgba(0, 0, 0, 0)', 'update-bar-breathe', 'infinite']);
  await calm.close();
});

it.each(['saved=8', 'state=getting', 'saved=20'])('the icon and the title stand where the plain cover has them (%s)', async (query) => {
  const cover = await open('case=cover', 390);
  const screen = await open(query, 390);
  for (const part of ['.update-cover img', '.update-cover p']) {
    const [a, b] = [await box(cover, part), await box(screen, part)];
    expect(Math.abs(a.x - b.x), part).toBeLessThan(1);
    expect(Math.abs(a.y - b.y), part).toBeLessThan(1);
  }
  await cover.close();
  await screen.close();
});

it('the button is a 48px target', async () => {
  const page = await open('state=failed&font=1.6');
  expect((await box(page, '.update-cover button')).height).toBeGreaterThanOrEqual(48);
  await page.close();
});
