import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Issue #1401 (docs/ui-rules.md rule 54) on a phone: what a total covers, the shop and the days, stands within 48px of its figure, and
// the picker of a page that always counts every shop says All shops. The page is layout/totals-scope.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const ALL = ['evening', 'collect', 'evaluation', 'owe', 'oweLate', 'lending'];

describe.each([[412, 915], [360, 760]])('totals at %s by %s', (width, height) => {
  it.each(['evening', 'collect', 'control', 'evaluation', 'owe', 'oweLate', 'shop', 'home', 'lending'])('%s says what each total covers beside it', async (name) => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/totals-scope.html?page=${name}`, page.locator('main .covers, main .ev-period'));
    // The app's own font, not the wider one drawn while it loads (issue #775).
    await settle(page.locator('main'));
    const seen = await page.evaluate(() => {
      const box = (e: Element) => e.getBoundingClientRect();
      const labels = [...document.querySelectorAll('main .covers, main .ev-period')].filter((e) => box(e).height > 0);
      // The figure a person reads first in each group; the figures under it in the same group are of the same shops and days.
      const totals = [...document.querySelectorAll('main .key-figure-value, main .rc-total, main .rt-total, main .ev-hero, main .an-stats:not([data-testid="range-detail"]) > :first-child .an-stat-value, main .home-figures > :first-child dd')];
      return {
        picker: document.querySelector('.top-title-name')?.textContent ?? '',
        page: document.documentElement.scrollWidth,
        labels: labels.map((e) => e.textContent ?? ''),
        totals: totals.map((t) => {
          const at = box(t);
          // The space between the total and the nearest line above it (or inside its own box).
          const gaps = labels.map((l) => (t.contains(l) ? 0 : at.top - box(l).bottom)).filter((g) => g >= -1);
          return { text: t.textContent ?? '', gap: Math.min(...gaps) };
        }),
      };
    });
    expect(seen.totals.length).toBeGreaterThan(0);
    for (const t of seen.totals) expect(t.gap, `${t.text}: how far below what it covers`).toBeLessThanOrEqual(48);
    for (const l of seen.labels) expect(l.trim(), 'the line says something').not.toBe('');
    if (ALL.includes(name)) expect(seen.picker).toBe(name === 'evening' ? 'The shops of this report' : 'All shops');
    else expect(seen.picker).not.toMatch(/^All/);
    expect(seen.page, 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});

it.each([1024, 1366, 1920])('keeps every figure of What my stock is worth inside its card, with large amounts, at %ipx (issue #1505)', async (width) => {
  const page = await browser.newPage({ viewport: { width, height: 850 } });
  await openLayout(page, 'layout/totals-scope.html?page=evaluation', page.locator('.ev-figure').first());
  await settle(page.locator('main'));
  const past = await page.evaluate(() =>
    [...document.querySelectorAll('.ev-card')].flatMap((card) => {
      const edge = card.getBoundingClientRect().right;
      return [...card.querySelectorAll('dt, dd')].filter((e) => e.getBoundingClientRect().right > edge).map((e) => e.textContent);
    }),
  );
  expect(await page.locator('.ev-card').count()).toBeGreaterThan(1);
  expect(past).toEqual([]);
  await page.close();
});
