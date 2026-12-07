import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Add an item under the lines (issue #1048, FR-RET-109, ADR-149) on the real Record a sale and Buy stock forms, on a phone 360 and
// 412 wide (review of #1050: the real screens, not a stand-in). 20 lines are put on through the picker and the button itself; the
// button then stands right under the last line and before the payment, a 48px target inside the screen, with nothing scrolling
// sideways. A 21st pick lands in view with the cursor in its quantity box and the page never goes back up to the search; when the
// keyboard takes half the screen the box is still in view. Back adds nothing and leaves the page where it was, the cursor on the
// button.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const HEIGHT = 800;
const KEYBOARD_HEIGHT = 400;

type Box = { x: number; y: number; width: number; height: number };

interface Screen {
  name: string;
  query: string;
  picker: string;
  payment: string;
  qty: (i: number, branch: string) => string;
}

const SCREENS: Screen[] = [
  { name: 'Record a sale', query: 'sale', picker: 'sale-search', payment: '[data-tour="sale-payment"]', qty: (i) => `qty-${i}` },
  { name: 'Buy stock', query: 'restock', picker: 'restock-search', payment: '[data-tour="restock-paid"]', qty: (i, branch) => `q-${i}-${branch}` },
];

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const addButton = (page: Page) => page.getByRole('button', { name: 'Add an item' });
const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

/** Picks `name` in the full screen picker that is open, and waits for it to close. */
async function pick(page: Page, name: string) {
  const screen = page.locator('.ip-screen');
  await screen.getByRole('combobox').fill(name);
  await screen.getByRole('option', { name: new RegExp(`^${escaped(name)}`) }).first().click();
  await screen.waitFor({ state: 'detached' });
}

/** The form with `lines` lines: the first from the search at the top, the rest from Add an item under the lines. */
async function open(width: number, s: Screen, lines: number): Promise<{ page: Page; names: string[] }> {
  const page = await browser.newPage({ viewport: { width, height: HEIGHT }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  await openLayout(page, `layout/add-item-below.html?screen=${s.query}`, page.locator(`#${s.picker}-open`));
  const names = await page.evaluate(() => (window as unknown as { names: string[] }).names);
  await page.locator(`#${s.picker}-open`).click();
  await pick(page, names[0] ?? '');
  for (let i = 1; i < lines; i++) {
    await addButton(page).click();
    await pick(page, names[i] ?? '');
    await page.locator('.line-card').nth(i).waitFor();
  }
  expect(await page.locator('.line-card').count()).toBe(lines);
  await addButton(page).scrollIntoViewIfNeeded();
  return { page, names };
}

const branchOf = (page: Page) => page.evaluate(() => (window as unknown as { branch: string }).branch);

describe.each(SCREENS.flatMap((s) => [360, 412].map((width) => ({ ...s, width }))))('$name with 20 lines at $width px wide', (s) => {
  it('has Add an item right under the last line and before the payment, a 48px target, nothing sideways', async () => {
    const { page } = await open(s.width, s, 20);
    // The last line and the button are read in one frame (two reads apart let a line that grows in between pass for a gap), once
    // as the 20th line lands and again once the form is still (its stock and prices read): right under it both times, and the
    // button never moves on the page, so a thumb going for it does not miss (review of #1050: the Buy stock stock hints).
    const placed = () => page.evaluate(() => {
      const cards = document.querySelectorAll('.line-card');
      const last = (cards[cards.length - 1] as HTMLElement).getBoundingClientRect();
      const add = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add an item')?.getBoundingClientRect();
      return { gap: (add?.top ?? 0) - last.bottom, top: (add?.top ?? 0) + window.scrollY };
    });
    const landed = await placed();
    await page.waitForTimeout(1000);
    await settle(addButton(page));
    const still = await placed();
    for (const { gap } of [landed, still]) {
      expect(gap).toBeGreaterThanOrEqual(-0.5);
      expect(gap).toBeLessThanOrEqual(32);
    }
    expect(Math.abs(still.top - landed.top), `the button stood at ${landed.top}, then at ${still.top}`).toBeLessThanOrEqual(1);
    const add = (await addButton(page).boundingBox()) as Box;
    const paid = (await page.locator(s.payment).boundingBox()) as Box;
    expect(paid.y).toBeGreaterThanOrEqual(add.y + add.height - 0.5);
    expect(add.height).toBeGreaterThanOrEqual(48);
    expect(add.width).toBeGreaterThanOrEqual(48);
    expect(add.x).toBeGreaterThanOrEqual(0);
    expect(add.x + add.width).toBeLessThanOrEqual(s.width);
    const plus = (await addButton(page).locator('svg').boundingBox()) as Box;
    expect(plus.y + plus.height / 2).toBeGreaterThan(add.y);
    expect(plus.y + plus.height / 2).toBeLessThan(add.y + add.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.close();
  }, 180000);

  it('adds the 21st line in view with the cursor in its quantity, still in view with the keyboard up, never back at the top', async () => {
    const { page, names } = await open(s.width, s, 20);
    const box = s.qty(20, await branchOf(page));
    expect(await scrollY(page)).toBeGreaterThan(HEIGHT);
    await addButton(page).click();
    await pick(page, names[20] ?? '');
    await page.waitForFunction((id) => document.activeElement?.id === id, box);
    expect(await page.locator('.line-card').count()).toBe(21);
    const inView = async (height: number) => {
      const b = (await page.locator(`#${box}`).boundingBox()) as Box;
      expect(b.y).toBeGreaterThanOrEqual(0);
      expect(b.y + b.height).toBeLessThanOrEqual(height);
    };
    await inView(HEIGHT);
    expect(await scrollY(page)).toBeGreaterThan(HEIGHT);
    // The keyboard: what can be seen shrinks to half, and the box is brought back into view.
    await page.setViewportSize({ width: s.width, height: KEYBOARD_HEIGHT });
    await page.waitForTimeout(300);
    await inView(KEYBOARD_HEIGHT);
    const last = (await page.locator('.line-card').last().boundingBox()) as Box;
    const add = (await addButton(page).boundingBox()) as Box;
    expect(add.y).toBeGreaterThanOrEqual(last.y + last.height - 0.5);
    await page.close();
  }, 180000);

  it('closes on Back without adding, the page where it was and the cursor on the button', async () => {
    const { page } = await open(s.width, s, 20);
    // The real form reads a little after the last line lands (prices, stock hints): measured once it is still. Where the button
    // stands on the screen is what the person sees; the scroll offset alone moves when content above loads (scroll anchoring).
    await page.waitForTimeout(1000);
    // Where a person taps it: in the middle of the screen, clear of the sticky bar at the bottom of Record sale, so the tap
    // itself moves nothing (a button under that bar makes the test's click scroll the page first).
    await addButton(page).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await settle(addButton(page));
    expect(await addButton(page).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('button') === el;
    })).toBe(true);
    const at = async () => [Math.round(((await addButton(page).boundingBox()) as Box).y), await scrollY(page)] as const;
    const [before, scrolledBefore] = await at();
    await addButton(page).click();
    await page.locator('.ip-screen').getByRole('button', { name: 'Back' }).click();
    await page.locator('.ip-screen').waitFor({ state: 'detached' });
    expect(await page.locator('.line-card').count()).toBe(20);
    await page.waitForFunction(() => document.activeElement?.textContent === 'Add an item');
    // The picker's own history step is taken off again; give it a moment, then the page has not moved.
    await page.waitForTimeout(300);
    await settle(addButton(page));
    const [after, scrolledAfter] = await at();
    expect(Math.abs(after - before), `button at ${before} then ${after}; scrolled ${scrolledBefore} then ${scrolledAfter}`).toBeLessThanOrEqual(1);
    await page.close();
  }, 180000);
});

// Review of #1050: on Buy stock the "In stock now" hint is a block two lines high from the first draw, so no line grows or shrinks
// under Add an item when its stock arrives on one line, wraps to two, comes back with no rows or cannot be read.
describe.each([360, 412])('Buy stock stock hints at %i px wide', (width) => {
  it('keep every line the height it had when it landed, a failed read, no rows and a wrapped hint alike', async () => {
    const s = SCREENS[1] as Screen;
    const { page } = await open(width, s, 1);
    const special = await page.evaluate(() => (window as unknown as { special: string[] }).special);
    const heights = () => page.evaluate(() => [...document.querySelectorAll('.line-card')].map((c) => c.getBoundingClientRect().height));
    const landed: number[] = [];
    for (const name of special) {
      await addButton(page).click();
      await pick(page, name);
      await page.locator('.line-card').nth(landed.length + 1).waitFor();
      landed.push((await heights())[landed.length + 1] ?? 0);
    }
    await page.waitForTimeout(1000);
    await settle(addButton(page));
    const still = await heights();
    special.forEach((name, n) => expect(Math.abs((still[n + 1] ?? 0) - (landed[n] ?? 0)), `${name}: ${landed[n]} then ${still[n + 1]}`).toBeLessThanOrEqual(0.5));
    // What each case drew once still: nothing for the failed read and no rows, a hint for the long one (two lines at 360 wide).
    const hints = await page.evaluate(() => [...document.querySelectorAll('.line-card')].slice(1).map((c) => {
      const h = c.querySelector('.stock-hint') as HTMLElement;
      const text = document.createRange();
      text.selectNodeContents(h);
      return { held: h.dataset.testid?.endsWith('-held') ?? false, lines: Math.round(text.getBoundingClientRect().height / parseFloat(getComputedStyle(h).lineHeight)), box: h.getBoundingClientRect().height, line: parseFloat(getComputedStyle(h).lineHeight) };
    }));
    expect(hints.map((h) => h.held)).toEqual([true, true, false]);
    if (width === 360) expect(hints[2]?.lines).toBe(2);
    for (const h of hints) expect(Math.abs(h.box - 2 * h.line)).toBeLessThanOrEqual(0.5);
    await page.close();
  }, 180000);
});

