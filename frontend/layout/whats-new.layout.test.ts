import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Issue #1623: the line on Home stays small and whole on every phone, its Close is a full target that covers no word, and it leaves no
// gap when it goes; every word of the list can be read. The page is layout/whats-new.html. With LAYOUT_SHOTS=<folder> it saves the pictures.

const SHOTS = process.env.LAYOUT_SHOTS;
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

async function open(width: number, params: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: width < 720 ? 915 : 800 }, ...(width < 720 && { hasTouch: true, isMobile: true }) });
  await openLayout(page, `layout/whats-new.html?${params}`, page.locator('main h1'));
  await settle(page.locator('main'));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/whats-new-${params.replace(/\W+/g, '-')}-${width}.png` });
  return page;
}
const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`${selector} is not on the page`);
  return { ...b, right: b.x + b.width, bottom: b.y + b.height };
};
const pageWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

describe('what is new (issue #1623)', () => {
  it.each([[320, '1.3', 'light'], [360, '1', 'light'], [412, '1', 'light'], [412, '1', 'dark'], [1366, '1', 'light']] as const)('the line on Home at %ipx, text %s, %s', async (width, font, theme) => {
    const page = await open(width, `page=line&font=${font}&theme=${theme}`);
    try {
      expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      expect(await pageWidth(page)).toBeLessThanOrEqual(width);
      const [line, words, link, close] = [await box(page, '.whats-new-line'), await box(page, '.whats-new-line p'), await box(page, '.whats-new-line a'), await box(page, '.whats-new-close')];
      expect(Math.min(close.width, close.height, link.height)).toBeGreaterThanOrEqual(47.5);
      expect(words.right, 'words under Close').toBeLessThanOrEqual(close.x + 1);
      expect(link.bottom).toBeLessThanOrEqual(line.bottom);
      // Quiet: at the usual text size no more than three lines of words and the button.
      if (font === '1') expect(line.height).toBeLessThanOrEqual(width < 720 ? 160 : 80);
      const next = page.locator('main .ui-card');
      const before = (await next.boundingBox())!.y;
      await page.locator('.whats-new-close').click();
      expect(await page.locator('.whats-new-line').count()).toBe(0);
      expect(before - (await next.boundingBox())!.y, 'the room it took is given back').toBeGreaterThanOrEqual(line.height);
    } finally {
      await page.close();
    }
  });

  it.each([[320, '1.3', 'light'], [412, '1', 'light'], [412, '1', 'dark'], [1366, '1', 'light']] as const)('the list at %ipx, text %s, %s: every word is there', async (width, font, theme) => {
    const page = await open(width, `page=list&font=${font}&theme=${theme}`);
    try {
      expect(await pageWidth(page)).toBeLessThanOrEqual(width);
      const rows = await page.locator('main .list-row').evaluateAll((all) => all.map((row) => {
        const title = row.querySelector<HTMLElement>('.list-row-title')!;
        return { height: row.getBoundingClientRect().height, cut: title.scrollWidth > title.clientWidth + 1 || title.scrollHeight > title.clientHeight + 1 };
      }));
      expect(rows).toHaveLength(4);
      expect(rows.filter((row) => row.cut || row.height < 47.5)).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
