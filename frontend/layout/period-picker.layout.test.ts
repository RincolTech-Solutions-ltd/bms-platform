import { chromium, devices, webkit, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The one PeriodPicker on a phone (issue #971), in Chromium at 360, 390 and 412 wide: the four periods (Today, This week, This
// month, Custom) are 48 by 48px targets 8px apart inside the page, and the Choose the days sheet stacks From and To one under the
// other, each the full width of the sheet, 8px or more apart, with nothing past the sheet's edge or the screen's. Every screen
// with a date range draws this one component, so this holds for all of them; the periods are measured alone, on the real Cash
// summary and Expenses report screens, in the Sales analysis wrapper, and as an item of a nowrap flex row and an auto grid track,
// with no period's words cut off; the nowrap row has a 160px select beside the picker and nothing may pass the screen. From
// 720px the periods share one row and the sheet is a dialog, From still above To inside it. The page is layout/period-picker.html.
// LAYOUT_WEBKIT=1 runs every check in Playwright's WebKit instead, the phone cases with its iPhone 13 descriptor at each width
// (#971 review), where WebKit runs (it hangs on some Macs). That WebKit is a desktop build: it draws no iOS date control and may
// not match the iOS only `@supports (-webkit-touch-callout: none)` block, so the first case writes down whether it does. Only an
// iPhone, or the iOS Simulator, shows the native control.

const WEBKIT = process.env.LAYOUT_WEBKIT === '1';
let browser: Browser;

/** A phone of `width`: an iPhone 13 at that width under WebKit, a touch screen in Chromium. */
function phone(width: number): BrowserContextOptions {
  return WEBKIT ? { ...devices['iPhone 13'], viewport: { width, height: 800 } } : { viewport: { width, height: 800 }, hasTouch: true, isMobile: true };
}

beforeAll(async () => {
  browser = await (WEBKIT ? webkit : chromium).launch();
});

afterAll(async () => {
  await browser?.close();
});

const TAP = 48;
const GAP = 8;
type Box = { x: number; y: number; width: number; height: number };

async function boxes(page: Page, selector: string): Promise<Box[]> {
  return page.locator(selector).evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }));
}

/** The clear space between two boxes: across when they share a row, down when one stands under the other. */
function apart(a: Box, b: Box): number {
  return Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width), b.y - (a.y + a.height), a.y - (b.y + b.height));
}

/** The four periods: 48 by 48px, 8px apart, inside the screen, and the page never scrolls sideways. */
async function checkPeriods(page: Page, width: number, what: string) {
  const periods = await boxes(page, '.period-picker .segmented > button');
  expect(periods, what).toHaveLength(4);
  for (const [i, b] of periods.entries()) {
    expect(b.width, `${what}: period ${i} width`).toBeGreaterThanOrEqual(TAP);
    expect(b.height, `${what}: period ${i} height`).toBeGreaterThanOrEqual(TAP);
    expect(b.x, `${what}: period ${i} left`).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width, `${what}: period ${i} right`).toBeLessThanOrEqual(width);
    for (const other of periods.slice(i + 1)) expect(apart(b, other), `${what}: period ${i} gap`).toBeGreaterThanOrEqual(GAP);
  }
  // No period's words are cut off or spill out of it.
  const clipped = await page.locator('.period-picker .segmented > button').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));
  expect(clipped, `${what}: cut off`).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `${what}: page width`).toBeLessThanOrEqual(width);
}

/** Opens Choose the days from Custom and gives From, To, the sheet and the width inside the sheet body's padding. */
async function openSheet(page: Page) {
  await page.locator('.period-picker .segmented > button', { hasText: 'Custom' }).click();
  await page.locator('.sheet-actions button').last().waitFor();
  await settle(page.locator('.sheet-panel'));
  const [panel] = await boxes(page, '.sheet-panel');
  // The client width leaves out a scrollbar, so a scrolling body still measures its fields against the room they have.
  const inner = await page.locator('.sheet-body').evaluate((el) => {
    const s = getComputedStyle(el);
    return { room: el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight), scroll: el.scrollWidth, client: el.clientWidth };
  });
  expect(inner.scroll, 'the sheet scrolls sideways').toBeLessThanOrEqual(inner.client);
  const fields = await boxes(page, '.sheet-body input[type="date"]');
  expect(fields).toHaveLength(2);
  const [from, to] = fields as [Box, Box];
  expect(apart(from, to), 'From to To').toBeGreaterThanOrEqual(GAP);
  for (const [name, f] of [['From', from], ['To', to]] as const) {
    expect(f.x, `${name} left`).toBeGreaterThanOrEqual(panel!.x);
    expect(f.x + f.width, `${name} right`).toBeLessThanOrEqual(panel!.x + panel!.width);
    expect(f.height, `${name} height`).toBeGreaterThanOrEqual(TAP);
  }
  return { from, to, room: inner.room };
}

describe.each([360, 390, 412])('the period picker at %ipx (#971)', (width) => {
  it('keeps the periods 48px and 8px apart, and stacks From and To inside the sheet', async () => {
    const page = await browser.newPage(phone(width));
    await openLayout(page, 'layout/period-picker.html', page.locator('.period-picker'));
    await settle(page.locator('main'));
    const ios = await page.evaluate(() => CSS.supports('-webkit-touch-callout', 'none'));
    console.info(`${WEBKIT ? 'webkit' : 'chromium'} at ${width}px: @supports (-webkit-touch-callout: none) is ${ios}`);
    await checkPeriods(page, width, 'alone');

    const { from, to, room } = await openSheet(page);
    expect(to.y, 'To stands under From').toBeGreaterThanOrEqual(from.y + from.height);
    for (const [name, f] of [['From', from], ['To', to]] as const) {
      expect(f.x + f.width, `${name} right`).toBeLessThanOrEqual(width);
      // Full width: the field fills the sheet's body inside its padding.
      expect(Math.abs(f.width - room), `${name} full width`).toBeLessThanOrEqual(1);
    }
    const actions = await boxes(page, '.sheet-actions button');
    for (const [i, b] of actions.entries()) {
      expect(b.height, `sheet button ${i}`).toBeGreaterThanOrEqual(TAP);
      expect(b.x + b.width, `sheet button ${i} right`).toBeLessThanOrEqual(width);
      for (const other of actions.slice(i + 1)) expect(apart(b, other), `sheet button ${i} gap`).toBeGreaterThanOrEqual(GAP);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width with the sheet').toBeLessThanOrEqual(width);
    await page.close();
  });

  it.each(['cash', 'expenses', 'analytics', 'nowrap', 'grid'])('keeps the periods 48px and 8px apart in the %s host', async (host) => {
    const page = await browser.newPage(phone(width));
    await openLayout(page, `layout/period-picker.html?host=${host}`, page.locator('.period-picker'));
    await settle(page.locator('main'));
    await checkPeriods(page, width, host);
    // In a block host the picker takes the full line inside main's padding; in the nowrap row it and the select both fit.
    const [picker] = await boxes(page, '.period-picker');
    const room = await page.locator('main').evaluate((el) => {
      const s = getComputedStyle(el);
      return el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
    });
    if (host === 'nowrap') {
      const [select] = await boxes(page, 'main select');
      expect(select!.x + select!.width, 'the select inside the screen').toBeLessThanOrEqual(width);
      expect(apart(picker!, select!), 'picker to select').toBeGreaterThanOrEqual(GAP);
    } else if (host !== 'grid') expect(Math.abs(picker!.width - room), `${host}: picker width`).toBeLessThanOrEqual(1);
    await page.close();
  });
});

describe.each([720, 1024])('the period picker at %ipx, from where the periods share a row (#971)', (width) => {
  it('puts the periods on one row and From above To, 8px apart, inside the dialog', async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await openLayout(page, 'layout/period-picker.html', page.locator('.period-picker'));
    await settle(page.locator('main'));
    await checkPeriods(page, width, `${width}px`);
    const tops = new Set((await boxes(page, '.period-picker .segmented > button')).map((b) => Math.round(b.y)));
    expect(tops.size, 'one row of periods').toBe(1);
    // openSheet checks From and To are 8px or more apart, 48px tall and inside the dialog.
    const { from, to, room } = await openSheet(page);
    expect(to.y, 'To stands under From').toBeGreaterThanOrEqual(from.y + from.height);
    for (const [name, f] of [['From', from], ['To', to]] as const) expect(Math.abs(f.width - room), `${name} full width`).toBeLessThanOrEqual(1);
    await page.close();
  });
});

describe('the period picker just under 720px (#971)', () => {
  it('keeps the periods two by two at 719px', async () => {
    const page = await browser.newPage(phone(719));
    await openLayout(page, 'layout/period-picker.html', page.locator('.period-picker'));
    await settle(page.locator('main'));
    await checkPeriods(page, 719, '719px');
    const tops = new Set((await boxes(page, '.period-picker .segmented > button')).map((b) => Math.round(b.y)));
    expect(tops.size, 'two rows of periods').toBe(2);
    await page.close();
  });
});
