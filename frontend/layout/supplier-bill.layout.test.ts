import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The supplier invoice page on a phone (issue #1219): its details fit the screen, every value wraps inside it ("VF 778",
// "17 Dec 202", "UGX 2,380,00" and "Paid so far UGX" were cut at the right edge, the long "The invoice compared with the goods"
// row widening the table), at the default and a large font size, 412 and 360 wide. The lines table may scroll inside its own card.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe.each([
  [412, 1],
  [412, 1.25],
  [360, 1],
  [360, 1.25],
])('Supplier invoice at %ipx, font scale %s', (WIDTH, font) => {
  it('lays the details inside the screen, each value in its own box, with no sideways scroll', async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/supplier-bill.html?font=${font}`, page.getByTestId('supplier-bill'));
    const facts = page.locator('.facts-table');
    await facts.waitFor();
    await settle(facts);
    const m = await page.evaluate(() => {
      const table = document.querySelector<HTMLElement>('.facts-table');
      const wrap = table?.closest<HTMLElement>('.table-wrap');
      const box = wrap?.getBoundingClientRect();
      const cells = [...(table?.querySelectorAll<HTMLElement>('td') ?? [])].map((e) => {
        const r = e.getBoundingClientRect();
        return { text: (e.textContent ?? '').trim().slice(0, 40), right: r.right, overflow: e.scrollWidth - e.clientWidth };
      });
      return {
        page: document.documentElement.scrollWidth,
        wrapRight: box?.right ?? 1e9,
        wrapOverflow: (wrap?.scrollWidth ?? 0) - (wrap?.clientWidth ?? 0),
        cells,
      };
    });
    expect(m.page, 'page width').toBeLessThanOrEqual(WIDTH);
    expect(m.wrapRight, 'details right edge').toBeLessThanOrEqual(WIDTH);
    expect(m.wrapOverflow, 'details scroll sideways').toBeLessThanOrEqual(0);
    for (const c of m.cells) {
      expect(c.right, c.text).toBeLessThanOrEqual(m.wrapRight + 0.5);
      expect(c.overflow, `${c.text} spills out of its own box`).toBeLessThanOrEqual(0);
    }
    for (const text of ['TV 7781', '17 Dec 2026', 'UGX 2,380,000']) {
      expect(await facts.getByText(text, { exact: true }).first().isVisible(), text).toBe(true);
    }
    await page.close();
  });
});
