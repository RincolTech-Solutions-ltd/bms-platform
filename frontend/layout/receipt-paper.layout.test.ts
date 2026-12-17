import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// View receipt on a phone 412 wide, and narrower (issue #1203): the receipt as the PDF prints it fits the screen, at the default and a large
// font size, light and dark. Nothing on it reaches past the paper or the screen (the sale number, the date, Payment, the Amount
// column and the total were cut at the right edge), and the page never scrolls sideways.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(font: number, theme: string, WIDTH: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
  await openLayout(page, `layout/receipt-paper.html?font=${font}&theme=${theme}`, page.getByRole('button', { name: 'View receipt' }));
  await page.getByRole('button', { name: 'View receipt' }).click();
  const paper = page.locator('.receipt-paper');
  await paper.waitFor();
  await settle(paper);
  return page;
}

// 412 wide as in the videos, and 360 and 320 wide (review of #1208: the sale number and the date never wrap).
describe.each([
  [412, 1, 'light'],
  [412, 1.25, 'light'],
  [412, 1, 'dark'],
  [360, 1, 'light'],
  [360, 1.25, 'light'],
  [320, 1, 'light'],
  [320, 1.25, 'light'],
])('View receipt at %ipx, font scale %s, %s', (WIDTH, font, theme) => {
  it('fits the paper inside the screen, every part of it inside the paper, with no sideways scroll', async () => {
    const page = await open(font, theme, WIDTH);
    const m = await page.evaluate(() => {
      const paper = document.querySelector<HTMLElement>('.receipt-paper');
      const box = paper?.getBoundingClientRect();
      const parts = [...(paper?.querySelectorAll<HTMLElement>('p, dt, dd, th, td, h3') ?? [])].map((e) => {
        const r = e.getBoundingClientRect();
        return { text: (e.textContent ?? '').trim().slice(0, 30), left: r.left, right: r.right, overflow: e.scrollWidth - e.clientWidth };
      });
      return {
        page: document.documentElement.scrollWidth,
        left: box?.left ?? -1,
        right: box?.right ?? 1e9,
        paperOverflow: (paper?.scrollWidth ?? 0) - (paper?.clientWidth ?? 0),
        parts,
      };
    });
    expect(m.page, 'page width').toBeLessThanOrEqual(WIDTH);
    expect(m.left, 'paper left').toBeGreaterThanOrEqual(0);
    expect(m.right, 'paper right').toBeLessThanOrEqual(WIDTH);
    expect(m.paperOverflow, 'paper scrolls inside').toBeLessThanOrEqual(0);
    for (const p of m.parts) {
      expect(p.right, p.text).toBeLessThanOrEqual(m.right + 0.5);
      expect(p.left, p.text).toBeGreaterThanOrEqual(m.left - 0.5);
      expect(p.overflow, `${p.text} spills out of its own box`).toBeLessThanOrEqual(0);
    }
    for (const text of ['RCT-2026-000081', '17 Dec 2026', 'Cash', 'Amount (UGX)', '125,000', '170,000']) {
      expect(await page.locator('.receipt-paper').getByText(text, { exact: true }).first().isVisible(), text).toBe(true);
    }
    await page.close();
  });
});
