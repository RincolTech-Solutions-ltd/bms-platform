import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkEnds, offenders } from './amount-checks';
import { openLayout, settle } from './open';

// Home, the Cash book, Close the day and the Banking report (issues #1511 and #1406, ADR-236): each opens on today with one answer
// first, light and dark, on a phone (320px with large text, 390px) and on a laptop (1366 and 1920px); and at the sizes of #1406, 412 by
// 915 and 360 by 760, at least five days of the cash book and of the banking stand on the first screen. The page is
// layout/today-pages.html. With LAYOUT_SHOTS=<folder> it saves the pictures.

const SHOTS = process.env.LAYOUT_SHOTS;
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(width: number, height: number, params: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height }, ...(width < 720 && { hasTouch: true, isMobile: true }) });
  await openLayout(page, `layout/today-pages.html?${params}`, page.locator('main .key-figure-value'));
  await page.waitForFunction(() => !document.querySelector('main .loading, main .skeleton'));
  await settle(page.locator('main'));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${params.replace(/\W+/g, '-')}-${width}.png`, fullPage: true });
  return page;
}

const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`${selector} is not on the page`);
  return { ...b, right: b.x + b.width, bottom: b.y + b.height };
};

/** Nothing past the side of the screen, no amount broken or cut, every row and button to tap 48px tall, and no word of a button cut. */
async function checkWhole(page: Page, width: number) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
  const seen = await page.evaluate(() => {
    const shown = [...document.querySelectorAll<HTMLElement>('main :is(a.list-row, button.list-row, .tile, .rh-days), main .action-bar :is(a, button)')].filter((e) => e.checkVisibility());
    return {
      count: shown.length,
      small: shown.filter((e) => e.getBoundingClientRect().height < 47.5).map((e) => e.textContent),
      cut: shown.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent),
    };
  });
  expect(seen.count, 'things to tap').toBeGreaterThan(0);
  expect(seen.small, 'under 48px').toEqual([]);
  expect(seen.cut, 'words cut').toEqual([]);
  expect((await offenders(page)).bad).toEqual([]);
}

/** The first figure is readable on what is behind it: 4.5 to 1. */
async function contrast(page: Page): Promise<number> {
  return page.locator('main .key-figure-value').first().evaluate((el) => {
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const light = (colour: string) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = colour;
      canvas.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = canvas.getImageData(0, 0, 1, 1).data;
      const part = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return { l: 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b), a };
    };
    let at: Element | null = el;
    while (at && light(getComputedStyle(at).backgroundColor).a < 255) at = at.parentElement;
    const [one, two] = [light(getComputedStyle(el).color).l, light(getComputedStyle(at ?? document.body).backgroundColor).l].sort((x, y) => y - x) as [number, number];
    return (one + 0.05) / (two + 0.05);
  });
}

const PAGES = ['home', 'cash', 'close', 'banking'];

describe.each(['light', 'dark'])('today in the shop, %s', (theme) => {
  it.each(PAGES)('%s starts with its one answer on a phone 390px wide', async (name) => {
    const page = await open(390, 844, `page=${name}&theme=${theme}`);
    expect((await box(page, 'main .key-figure-value')).y, 'how far down the answer is').toBeLessThanOrEqual(260);
    expect(await contrast(page)).toBeGreaterThanOrEqual(4.5);
    await checkWhole(page, 390);
    await page.close();
  });

  it.each(PAGES)('%s fits 320px with large text', async (name) => {
    const page = await open(320, 640, `page=${name}&theme=${theme}&font=1.5`);
    await checkWhole(page, 320);
    await page.close();
  });

  it.each(PAGES.flatMap((name) => [1366, 1920].map((width) => [name, width] as const)))('%s fits a laptop %ipx wide', async (name, width) => {
    const page = await open(width, width === 1366 ? 768 : 1080, `page=${name}&theme=${theme}`);
    expect(await contrast(page)).toBeGreaterThanOrEqual(4.5);
    // The facts stand beside the work, so the page is not one long column.
    if (name !== 'banking') expect((await box(page, '.page-facts')).x).toBeGreaterThanOrEqual((await box(page, '.page-work')).right);
    await checkWhole(page, width);
    await page.close();
  });
});

describe('one day of several shops', () => {
  it.each([[360, 760, 1], [320, 640, 1.5], [1366, 768, 1]])('says in, out, other changes and expected of them together at %i by %i, text times %f', async (width, height, font) => {
    const page = await open(width, height, `page=cash&shops=2&font=${font}`);
    const all = await page.locator('.rt-drill-list > li > .list-row').first().innerText();
    for (const word of ['In UGX', 'Out UGX', 'Other changes UGX', 'Expected UGX']) expect(all.replace(/\s+/g, ' ')).toContain(word);
    await checkWhole(page, width);
    await page.close();
  });
});

describe('Home', () => {
  it.each([[390, 844], [360, 760]])('shows today, the quick buttons and the first thing that needs somebody on the first screen at %i by %i', async (width, height) => {
    const page = await open(width, height, 'page=home');
    const sold = await box(page, '[data-tour="home-sold"]');
    const quick = await box(page, '[data-tour="home-quick"]');
    const needs = await box(page, '[data-tour="home-needs"] a.list-row');
    const tabs = await box(page, '.tab-bar');
    expect(sold.bottom).toBeLessThanOrEqual(quick.y);
    expect(quick.bottom).toBeLessThanOrEqual(needs.y);
    expect(needs.bottom, 'above the tabs').toBeLessThanOrEqual(tabs.y);
    expect(await page.locator('[data-tour="home-quick"] a').allInnerTexts()).toEqual(['Sell', 'Buy stock', 'Expense', 'Count']);
    await page.close();
  });
});

describe.each([[412, 915], [360, 760]])('the days at %i by %i (issue #1406)', (width, height) => {
  /** How many of `rows` stand whole between the top bar and the bar at the bottom. */
  const whole = async (page: Page, rows: string) => {
    const bar = await box(page, '.action-bar');
    return page.locator(rows).evaluateAll((all, end) => all.filter((r) => r.getBoundingClientRect().height > 0 && r.getBoundingClientRect().bottom <= end).length, bar.y);
  };
  const DAYS = '.rt-drill-list > li > .list-row:not(:has-text("All"))';

  it('has five days of the cash book on the first screen, each below zero said in words', async () => {
    const page = await open(width, height, 'page=cash&below=1');
    await page.locator('.rh-days').click();
    await page.getByRole('dialog').getByText('Last 7 days', { exact: true }).click();
    // The first screen is what stands there with the sheet gone, its days drawn and nothing scrolled.
    await page.locator('.sheet-panel').waitFor({ state: 'detached' });
    await page.locator(DAYS).nth(6).waitFor();
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page.locator('main'));
    // Issue #1832: the list could stand one level up, on the month, which hung on whether the days came before the sheet was gone.
    expect(await page.locator(DAYS).count(), 'the seven days themselves, not their month').toBe(7);
    expect(await whole(page, DAYS), 'whole days on the first screen').toBeGreaterThanOrEqual(5);
    // Issue #1837: rows with a line under the day and rows with none end their amounts on one line, and All says what came in and went out.
    expect(await page.evaluate(checkEnds), 'amounts that do not end on one line').toEqual([]);
    const moved = page.locator('.rt-drill-list .rt-cash-moved');
    expect((await moved.innerText()).replace(/\s+/g, ' ')).toBe('In UGX 87,500,000, out UGX 10,500,000');
    expect(await moved.evaluate((e) => e.getBoundingClientRect().height < parseFloat(getComputedStyle(e).lineHeight) * 1.5), 'in and out on one line').toBe(true);
    const minus = await page.locator(DAYS).evaluateAll((all) => all.filter((r) => /-\s?UGX|UGX -/.test(r.textContent ?? '')).map((r) => r.textContent ?? ''));
    expect(minus.length, 'a day below zero').toBeGreaterThan(0);
    for (const words of minus) expect(words).toContain('Below zero: something was entered wrongly.');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.close();
  });

  it('has five days of the banking on the first screen, one line each', async () => {
    const page = await open(width, height, 'page=banking');
    expect(await whole(page, 'main .fold-row')).toBeGreaterThanOrEqual(5);
    await page.close();
  });

  it('says what to do about a day below zero, one tap from the causes', async () => {
    const page = await open(width, height, 'page=cash&below=1');
    const note = page.locator('main [role="note"]');
    expect(await note.innerText()).toContain('something was entered wrongly');
    expect(await note.getByRole('link').getAttribute('href')).toContain('/staff/retail/cash-summary/why');
    await page.close();
  });
});
