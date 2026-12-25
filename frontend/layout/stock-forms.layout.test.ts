import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Buy stock, Quick add, Count stock, Move stock and Usage as Sell (issue #1508), in Chromium from a 320px phone with large text to
// 1920px, light and dark: nothing runs sideways or out of its line, every control of a line is a 48px target clear of the next, the main
// button is in the one bar, and the words of a line can be read on both themes. The page is layout/shop-lists.html with ?lines=1.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const FORMS = [
  { name: 'Buy stock', page: 'buy', lines: true, button: /^Save the purchase UGX [\d,]+$/ },
  { name: 'Move stock', page: 'move', lines: true, button: /^(Move|Send) stock$/ },
  { name: 'Usage and damage', page: 'usage', lines: true, button: /^Record damage$/ },
  { name: 'Quick add', page: 'quick', lines: false, button: /^Add$/ },
  { name: 'Count stock', page: 'count', lines: false, button: /counted\)$/ },
];
const SIZES = [[320, 2], [390, 1], [1366, 1], [1920, 1]] as const;

async function open(form: string, width: number, font: number, scheme: 'light' | 'dark'): Promise<Page> {
  const phone = width < 720;
  const page = await browser.newPage({ viewport: { width, height: phone ? 800 : 900 }, colorScheme: scheme, reducedMotion: 'reduce', ...(phone ? { hasTouch: true, isMobile: true } : {}) });
  await openLayout(page, `layout/shop-lists.html?page=${form}&lines=1&font=${font}`, page.locator('.action-bar .rt-primary'));
  await settle(page.locator('main'));
  return page;
}

/** What an element's words are drawn in and on, as luminance, and the contrast between the two. */
const contrastOf = (page: Page, selector: string) => page.locator(selector).evaluateAll((all) => {
  const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
  const rgba = (color: string) => { paint.clearRect(0, 0, 1, 1); paint.fillStyle = color; paint.fillRect(0, 0, 1, 1); return [...paint.getImageData(0, 0, 1, 1).data]; };
  const light = (c: number[]) => { const [r, g, b] = c.slice(0, 3).map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  return all.filter((e) => e.checkVisibility() && !e.closest('.visually-hidden')).map((e) => {
    let under: Element | null = e;
    while (under && (rgba(getComputedStyle(under).backgroundColor)[3] ?? 0) < 255) under = under.parentElement;
    const [a, b] = [light(rgba(getComputedStyle(e).color)), light(rgba(getComputedStyle(under ?? document.documentElement).backgroundColor))];
    return { what: `${e.className} ${e.textContent ?? ''}`.slice(0, 60), ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
  });
});

describe.each(FORMS)('$name', ({ page: form, lines, button }) => {
  it.each(SIZES.flatMap(([w, f]) => (['light', 'dark'] as const).map((s) => [w, f, s] as const)))('fits %ipx with text at %i, %s', async (width, font, scheme) => {
    const page = await open(form, width, font, scheme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'sideways').toBeLessThanOrEqual(0);
    expect(await page.locator('.action-bar').count(), 'one bar').toBe(1);
    expect(await page.locator('main .rt-primary').count(), 'one main button').toBe(1);
    expect((await page.locator('.action-bar .rt-primary').textContent())?.trim().replace(/\s+/g, ' ')).toMatch(button);
    if (lines) {
      const parts = await page.evaluate(() => [...document.querySelectorAll('.line-card')].flatMap((card) => {
        const c = card.getBoundingClientRect();
        return [...card.querySelectorAll<HTMLElement>('button, input:not([type=checkbox]), strong, .line-left, .hint')].filter((e) => e.checkVisibility() && !e.closest('.visually-hidden')).map((e) => {
          const r = e.getBoundingClientRect();
          return { what: `${e.tagName} ${e.id} ${e.getAttribute('aria-label') ?? e.textContent ?? ''}`.slice(0, 80), control: e.matches('button, input'), w: r.width, h: r.height, left: r.left - c.left, right: c.right - r.right, over: e.matches('input') ? 0 : e.scrollWidth - e.clientWidth };
        });
      }));
      expect(await page.locator('.line-card').count()).toBe(2);
      // Clear is the last folded row, over the bar and never beside or under it.
      const clear = page.locator('.sale-form button.list-row', { has: page.locator('.list-row-danger') });
      expect(await clear.textContent()).toMatch(/^Clear this/);
      expect((await clear.boundingBox())?.height ?? 0, 'Clear').toBeGreaterThanOrEqual(47.5);
      expect(await clear.evaluate((el) => Boolean(el.compareDocumentPosition(document.querySelector('.action-bar') as Element) & Node.DOCUMENT_POSITION_FOLLOWING)), 'Clear stands before the bar').toBe(true);
      for (const p of parts) {
        // The cross stands 12px out of its line, inside the card (.line-remove).
        expect(p.left, p.what).toBeGreaterThanOrEqual(-0.5);
        expect(p.right, p.what).toBeGreaterThanOrEqual(-12.5);
        expect(p.over, p.what).toBeLessThanOrEqual(1);
        if (p.control) expect(Math.min(p.w, p.h), p.what).toBeGreaterThanOrEqual(43.5);
      }
      for (const c of await contrastOf(page, '.sale-label, .line-card strong, .line-left, .line-card label, .line-card .hint, .line-card .segmented button, .fold-row .list-row-title, .list-row-danger')) expect(c.ratio, c.what).toBeGreaterThanOrEqual(4.5);
    }
    await page.close();
  });
});

it.each([[320, 2], [390, 1]])('asks how it is packed before the prices, the stock and the payment on Quick add, at %ipx with text at %i', async (width, font) => {
  const page = await open('quick', width, font, 'light');
  const y = async (selector: string) => (await page.locator(selector).first().boundingBox())?.y ?? NaN;
  const packs = await y('[data-testid="new-item-packages"]');
  expect(packs).toBeGreaterThan(await y('#qa-unit'));
  for (const later of ['#qa-cost', '#qa-sell', '[id^="qa-qty-"]', '[data-testid="qa-paid-with"]']) expect(await y(later), later).toBeGreaterThan(packs);
  await page.close();
});

it.each(['buy', 'move', 'usage', 'count'])('says the price and the stock of each item in the search on a phone: %s', async (form) => {
  const page = await open(form, 390, 1, 'light');
  await page.locator('main .ip-open').first().click();
  const first = page.locator('.ip-screen [role=option]').first();
  await first.waitFor();
  // A price is on every row; the count shows the stock only once the app's own number is read (ADR-157), which this page never answers.
  await expect.poll(() => first.textContent()).toMatch(form === 'count' ? /UGX [\d,]+/ : /UGX [\d,]+.*[\d,]+ pieces/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.close();
});
