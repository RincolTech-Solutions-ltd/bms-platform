import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The pages before sign in (issue #1515): one heading, one main button, every link and button at least 48px high, nothing sideways, at
// every width we draw for and in both colours. The page is layout/public-pages.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

/** Each page, and how many main buttons it has. The application's is a brand button, and a page that offers only ways back has none. */
const PAGES: [string, number][] = [
  ['sign-in', 1], ['forgot', 1], ['forgot-sent', 1], ['reset', 1], ['reset-old', 1], ['invitation', 1], ['invitation-old', 0], ['find', 1], ['sign-up', 0],
  ['welcome', 1], ['welcome-shop', 1], ['maker', 1], ['not-found', 1], ['link-not-found', 0], ['member', 0],
];

describe.each([[320, 700, 1.5, 0], [390, 844, 1, 0], [390, 844, 1, 1], [1366, 768, 1, 0], [1366, 768, 1, 1], [1920, 1080, 1, 0]])('the pages before sign in at %i by %i, letters times %f, dark %i', (width, height, font, dark) => {
  it.each(PAGES)('%s', async (name, mains) => {
    const page = await browser.newPage({ viewport: { width, height } });
    await openLayout(page, `layout/public-pages.html?page=${name}&font=${font}&dark=${dark}`, page.locator('main h1'));
    await settle(page.locator('main'));
    const seen = await page.evaluate(() => {
      const main = document.querySelector('main') as HTMLElement;
      const shown = (e: Element) => e.getBoundingClientRect().height > 0 && !e.closest('.visually-hidden');
      const say = (e: Element) => `${e.tagName}.${e.className} ${(e.textContent ?? '').slice(0, 40)}`;
      return {
        headings: [...main.querySelectorAll('h1')].filter(shown).length,
        mains: [...main.querySelectorAll('.btn-primary')].filter(shown).length,
        small: [...main.querySelectorAll('a, button, summary, select, input:not([type=checkbox]):not([type=radio])')].filter((e) => shown(e) && !e.closest('p') && e.getBoundingClientRect().height < 47.5).map(say),
        out: [...main.querySelectorAll('*')].filter((e) => shown(e) && e.getBoundingClientRect().right > window.innerWidth + 1).map(say),
        wide: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(seen).toEqual({ headings: 1, mains, small: [], out: [], wide: seen.wide });
    expect(seen.wide).toBeLessThanOrEqual(0);
    await page.close();
  });
});

it.each([[390, 844], [320, 568]])('sign in at %i by %i: both boxes and the button are on the first screen', async (width, height) => {
  const page = await browser.newPage({ viewport: { width, height } });
  await openLayout(page, 'layout/public-pages.html?page=sign-in', page.locator('main h1'));
  await settle(page.locator('main'));
  const box = await page.getByRole('button', { name: 'Sign in' }).boundingBox();
  expect((box?.y ?? Infinity) + (box?.height ?? 0)).toBeLessThanOrEqual(height);
  await page.close();
});
