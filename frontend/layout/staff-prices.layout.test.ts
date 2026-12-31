import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The prices of a list opened to staff (issue #1808, FR-RET-155, ADR-254) on phones 360 and 390 wide, light and dark, and with text twice as
// large: beside the selling price on Prices and stock and on My stock, in the choice on Sell with no network, the owner's switch, and how the list stands on Quick add. Nothing
// goes past the screen, no figure is cut, every control is 48px, and the choice stays where it is when it is tapped. With LAYOUT_SHOTS=1 it saves
// the pictures in frontend/layout-shots/staff-prices, which is not committed.

let browser: Browser;
const SHOTS = process.env.LAYOUT_SHOTS === '1' ? resolve(process.cwd(), 'layout-shots/staff-prices') : null;

beforeAll(async () => {
  browser = await chromium.launch();
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

afterAll(async () => {
  await browser?.close();
});

async function open(width: number, params: string, ready: (page: Page) => Locator): Promise<Page> {
  // The top bar puts the person's own theme on, which follows the phone's.
  const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme: params.includes('theme=dark') ? 'dark' : 'light', deviceScaleFactor: SHOTS ? 2 : 1, hasTouch: true, isMobile: true });
  await openLayout(page, `layout/staff-prices.html?${params}`, ready(page));
  await settle(ready(page));
  return page;
}

const shot = async (page: Page, name: string, fullPage = false) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
};
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
const tall = async (target: Locator) => expect((await target.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(47.5);
/** The theme the page is drawn in. */
const themeOf = (page: Page) => page.evaluate(() => document.documentElement.dataset.theme);
/** The words and figures inside `scope` that go past the screen or are cut by their own box. */
const cut = (page: Page, scope: string) =>
  page.evaluate((s) => [...document.querySelectorAll<HTMLElement>(`${s}, ${s} *`)]
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 1 && (r.right > window.innerWidth + 0.5 || r.left < -0.5 || (getComputedStyle(e).overflowX !== 'visible' && e.scrollWidth > e.clientWidth + 1)); })
    .map((e) => `${e.className || e.tagName}: ${(e.textContent ?? '').slice(0, 60)}`), scope);

const CASES = [360, 390].flatMap((width) => (['light', 'dark'] as const).map((theme) => [width, theme] as const));

describe.each(CASES)('at %ipx, %s', (width, theme) => {
  it('Prices and stock has the list beside the selling price, and the packages under them', async () => {
    const page = await open(width, `page=prices&theme=${theme}`, (p) => p.locator('.ps-line'));
    await shot(page, `prices-seller-${width}-${theme}`);
    await fits(page, width);
    if (theme === 'dark') expect(await themeOf(page)).toBe('dark');
    expect(await cut(page, '.ps-line')).toEqual([]);
    expect(await page.locator('.ps-headings').textContent()).toContain('Wholesale');
    const first = await page.locator('.ps-line').first().textContent();
    for (const figure of ['18,000', '16,500', '160,000', '1,550,000']) expect(first).toContain(figure);
    expect(await page.locator('.ps-line', { hasText: 'Test wall bracket' }).textContent()).toContain('Same');
    expect(await page.locator('main').textContent()).not.toMatch(/buying price/i);
    await page.close();
  });

  it('Prices and stock names each list on its own line for the owner, and with two lists', async () => {
    for (const [who, params] of [['owner', 'role=admin'], ['two-lists', 'two=1']] as const) {
      const page = await open(width, `page=prices&theme=${theme}&${params}`, (p) => p.locator('.ps-line'));
      await shot(page, `prices-${who}-${width}-${theme}`);
      await fits(page, width);
      expect(await cut(page, '.ps-line'), who).toEqual([]);
      expect(await page.locator('.ps-line').first().textContent(), who).toMatch(/Wholesale UGX 16,500/);
      await page.close();
    }
  });

  it('My stock says both prices on the row, and every price in the opened one', async () => {
    const page = await open(width, `page=stock&theme=${theme}`, (p) => p.locator('.ps-line'));
    const line = page.locator('.ps-line').first();
    expect(await line.textContent()).toContain('Wholesale');
    await line.click();
    const prices = page.getByRole('list', { name: /^Prices of / });
    await prices.waitFor();
    await settle(prices);
    await shot(page, `stock-seller-${width}-${theme}`);
    await fits(page, width);
    expect(await prices.getByRole('listitem').count()).toBe(6);
    expect(await cut(page, '.ps-line, .ps-detail')).toEqual([]);
    expect(await page.locator('main').textContent()).not.toMatch(/buying price/i);
    await page.close();
  });

  it('Sell with no network has the choice for a seller, which stays under the finger and changes the price', async () => {
    const page = await open(width, `page=sale&theme=${theme}`, (p) => p.getByRole('radio', { name: 'Wholesale' }));
    await page.locator('#sale-search-open').click();
    await page.getByRole('combobox', { name: 'Find an item by name, code or category' }).fill('Test cable');
    await page.getByRole('option', { name: /^Test cable/ }).click();
    const total = page.getByTestId('line-total-0');
    await total.waitFor();
    expect(await total.textContent()).toContain('3,000');
    const pick = page.getByRole('radio', { name: 'Wholesale' });
    await pick.scrollIntoViewIfNeeded();
    await settle(pick);
    await tall(pick);
    const before = await pick.boundingBox();
    await pick.click();
    await expect.poll(() => total.textContent()).toContain('2,500');
    await settle(pick);
    const after = await pick.boundingBox();
    expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0)), 'the choice moved').toBeLessThanOrEqual(1);
    expect(Math.abs((after?.x ?? 0) - (before?.x ?? 0)), 'the choice moved').toBeLessThanOrEqual(1);
    await shot(page, `sale-seller-${width}-${theme}`);
    await fits(page, width);
    await page.close();
  });

  it('Price lists has the switch on each list that is in use, as a full target', async () => {
    const page = await open(width, `page=lists&theme=${theme}`, (p) => p.getByTestId('price-list-card'));
    await shot(page, `lists-owner-${width}-${theme}`, true);
    await fits(page, width);
    const switches = page.getByRole('switch', { name: /Everyone who sells can use these prices/ });
    expect(await switches.count()).toBe(2);
    expect(await switches.evaluateAll((all) => all.map((s) => (s as HTMLInputElement).checked))).toEqual([true, false]);
    await tall(page.locator('label', { has: switches.first() }).first());
    expect(await cut(page, '[data-testid="price-list-card"]')).toEqual([]);
    expect(await page.getByText(/^This list has its own minimum profit/).count()).toBe(1);
    await page.close();
  });

  it('Quick add says how the list stands, with no switch, and asks before the way to Price lists drops what was typed', async () => {
    for (const [name, params, words] of [['open', '', 'Everyone who sells can use Wholesale prices.'], ['closed', '&closed=1', 'Only administrators can use Wholesale prices.']] as const) {
      const page = await open(width, `page=add&theme=${theme}${params}`, (p) => p.getByRole('button', { name: /^Wholesale prices/ }));
      await page.getByRole('button', { name: /^Wholesale prices/ }).click();
      const standing = page.getByTestId('qa-wholesale-staff');
      await standing.waitFor();
      expect(await standing.textContent()).toContain(words);
      expect(await page.getByRole('switch').count()).toBe(0);
      await page.getByLabel(/^Wholesale price for one piece/).fill('16500');
      const link = page.getByRole('link', { name: 'Change in Price lists' });
      await link.scrollIntoViewIfNeeded();
      await settle(link);
      await tall(link);
      await shot(page, `add-${name}-${width}-${theme}`);
      const before = await link.boundingBox();
      await link.click();
      const stay = page.getByRole('button', { name: 'Stay here' });
      await stay.scrollIntoViewIfNeeded();
      await settle(stay);
      await tall(stay);
      await tall(page.getByRole('link', { name: 'Leave without saving' }));
      await shot(page, `add-${name}-asks-${width}-${theme}`);
      expect((await link.boundingBox())?.x).toBe(before?.x);
      await fits(page, width);
      expect(await cut(page, '[data-testid="qa-wholesale-staff"]')).toEqual([]);
      await stay.click();
      expect(await page.getByLabel(/^Wholesale price for one piece/).inputValue()).toBe('16,500');
      await page.close();
    }
  });
});

describe('with text twice as large, 360 wide', () => {
  it.each(['prices', 'stock', 'lists'])('%s goes past the screen nowhere', async (at) => {
    const page = await open(360, `page=${at}&font=2`, (p) => (at === 'lists' ? p.getByTestId('price-list-card') : p.locator('.ps-line')));
    if (at === 'stock') await page.locator('.ps-line').first().click();
    await shot(page, `large-${at}-360`);
    await fits(page, 360);
    await page.close();
  });
});
