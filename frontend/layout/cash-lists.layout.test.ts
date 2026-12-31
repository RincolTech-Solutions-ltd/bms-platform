import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { onDay, openLayout, settle } from './open';

// The cash lists, who owes and the supplier pages as rows (issue #1513, part of #1408; docs/ui-rules.md rule 68) in a real browser: a row
// is at most 72px high and holds no button of its own, no red button stands on a list, enough rows are on the first screen, and
// nothing runs past the screen at 320px with large text, on a phone, a laptop or a wide screen, in light and dark. The page is
// layout/money-pages.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

/** The staff top bar on a phone, which the fixture does not draw (as layout/compact-header.layout.test.ts). */
const TOP_BAR = 72;
const LISTS = ['expenses', 'savings', 'banking', 'withdrawals', 'advances', 'suppliers', 'payables'];
const ROW = 'main .row-list .list-row';

async function open(name: string, width: number, height: number, theme = 'light', more = '', day = ''): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 1024, isMobile: width < 1024 });
  if (day) await onDay(page, day);
  await openLayout(page, `layout/money-pages.html?page=${name}&theme=${theme}${more}`, page.locator(more ? 'main .key-figure-value' : ROW));
  await settle(page.locator('main'));
  return page;
}

/** What stands past the right edge of the screen, and texts drawn too faint on what is behind them. */
async function faults(page: Page) {
  return page.evaluate(() => {
    const wide = document.documentElement.scrollWidth > window.innerWidth ? [`page ${document.documentElement.scrollWidth}px wide`] : [];
    const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
    const light = ([r = 0, g = 0, b = 0]: number[]) => [r, g, b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
    const behind = (e: Element | null): number[] => {
      for (let at = e; at; at = at.parentElement) {
        const c = rgb(getComputedStyle(at).backgroundColor);
        if (c.length === 3 || c[3] === 1) return c;
      }
      return [255, 255, 255];
    };
    const faint = [...document.querySelectorAll<HTMLElement>('main .list-row-title, main .list-row-meta, main .list-row-amount, main .key-figure-value')]
      .filter((e) => e.getBoundingClientRect().height > 0)
      .filter((e) => {
        const [a, b] = [light(rgb(getComputedStyle(e).color)), light(behind(e))].sort((x, y) => y - x) as [number, number];
        return (a + 0.05) / (b + 0.05) < 4.5;
      }).map((e) => `too faint: ${e.textContent}`);
    const past = [...document.querySelectorAll<HTMLElement>('main .list-row, main .list-row *')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 0.5).map((e) => `past the edge: ${e.textContent}`);
    return [...wide, ...faint, ...past];
  });
}

// The rows on the first screen, a row counted when its name shows above the bar at the bottom.
// In a new year most days in the lists are of the last one and carry their year (issue #1832): the rows stay as low, and as many.
describe.each([[412, 915, 7, ''], [360, 760, 4, ''], [412, 915, 7, '2027-01-02'], [360, 760, 4, '2027-01-02']])('rows on a phone %i by %i, at least %i of them %s', (width, height, atLeast, day) => {
  it.each(LISTS)('%s: low rows with no buttons on them, enough of them at once', async (name) => {
    const page = await open(name, width, height, 'light', '', day);
    if (day && !['expenses', 'payables'].includes(name)) expect(await page.locator('main').innerText(), 'a day of last year').toMatch(/ Dec 2026/);
    const seen = await page.evaluate(({ sel, top }) => {
      const bar = document.querySelector('.action-bar')?.getBoundingClientRect().top ?? window.innerHeight;
      const rows = [...document.querySelectorAll<HTMLElement>(sel)].filter((e) => e.getBoundingClientRect().height > 0);
      return {
        // The one row with a name too long for the phone wraps, whole (rule 44); every other row is one name and one line.
        heights: rows.filter((r) => !/with a long name/.test(r.textContent ?? '')).map((r) => ({ is: Math.round(r.getBoundingClientRect().height), text: r.textContent })),
        above: rows.filter((r) => r.getBoundingClientRect().top + top + 40 <= bar).length,
        inRows: document.querySelectorAll('main .row-list .list-row button, main .row-list .list-row a').length,
        red: document.querySelectorAll('main .row-list .btn-danger, main .row-list .list-row-danger').length,
      };
    }, { sel: ROW, top: TOP_BAR });
    for (const h of seen.heights) {
      expect(h.is, `${h.text}`).toBeLessThanOrEqual(72);
      expect(h.is, `${h.text}`).toBeGreaterThanOrEqual(48);
    }
    expect(seen.above, 'rows on the first screen').toBeGreaterThanOrEqual(atLeast);
    expect(seen.inRows, 'buttons on a row').toBe(0);
    expect(seen.red, 'red buttons on the list').toBe(0);
    await page.close();
  });
});

describe.each(['light', 'dark'])('the lists fit in %s', (theme) => {
  it.each(LISTS)('%s: at 320px with large text, 390, 1366 and 1920px', async (name) => {
    for (const [width, height, font] of [[320, 640, 1.5], [390, 844, 1], [1366, 768, 1], [1920, 1080, 1]] as const) {
      const page = await open(name, width, height, theme);
      await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; }, font);
      await settle(page.locator('main'));
      expect(await faults(page), `${name} at ${width}px`).toEqual([]);
      await page.close();
    }
  });

  it.each([['expenses', '&record=e0'], ['banking', '&record=b0'], ['advances', '&who=q0'], ['payables', '&who=q0']])('%s opened (%s)', async (name, more) => {
    for (const [width, height, font] of [[320, 640, 1.5], [390, 844, 1]] as const) {
      const page = await open(name, width, height, theme, more);
      await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; }, font);
      await settle(page.locator('main'));
      expect(await faults(page), `${name}${more} at ${width}px`).toEqual([]);
      for (const target of await page.locator('main button:visible, main a:visible').all()) {
        const box = await target.boundingBox();
        expect(box?.height ?? 0, (await target.textContent()) ?? '').toBeGreaterThanOrEqual(47.5);
      }
      await page.close();
    }
  });
});

it('calls a person who owes in two taps (#1408)', async () => {
  const page = await open('advances', 412, 915);
  await page.locator(ROW, { hasText: 'Test Owner 02' }).click();
  expect(await page.getByRole('link', { name: 'Call Test Owner 02' }).getAttribute('href')).toMatch(/^tel:/);
  await page.close();
});
