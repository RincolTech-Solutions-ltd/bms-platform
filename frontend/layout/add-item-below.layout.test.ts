import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// Add an item under the lines (issue #1048, FR-RET-109, ADR-149) on a phone 360 and 412 wide with 20 sale lines: the button stands
// right under the last line, inside the screen with a 48px target, and nothing scrolls sideways. A tap opens the full screen item
// picker; a pick adds the 21st line under the 20th, in view with the cursor in its quantity, the button under it again, and the page
// never goes back up to the search. Back adds nothing and leaves the page where it was with the cursor on the button.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const HEIGHT = 800;

type Box = { x: number; y: number; width: number; height: number };

async function open(width: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: HEIGHT }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  await openLayout(page, 'layout/add-item-below.html', page.getByRole('button', { name: 'Add an item' }));
  const add = page.getByRole('button', { name: 'Add an item' });
  await add.scrollIntoViewIfNeeded();
  return page;
}

const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

describe.each([360, 412])('Add an item under 20 lines at %ipx wide', (width) => {
  it('stands right under the last line, a 48px target inside the screen, and nothing scrolls sideways', async () => {
    const page = await open(width);
    const cards = page.locator('.line-card');
    expect(await cards.count()).toBe(20);
    const last = (await cards.last().boundingBox()) as Box;
    const add = (await page.getByRole('button', { name: 'Add an item' }).boundingBox()) as Box;
    // Under the last line, with only the gap between them, and before the payment.
    expect(add.y).toBeGreaterThanOrEqual(last.y + last.height - 0.5);
    expect(add.y - (last.y + last.height)).toBeLessThanOrEqual(32);
    const paid = (await page.locator('fieldset').last().boundingBox()) as Box;
    expect(paid.y).toBeGreaterThanOrEqual(add.y + add.height - 0.5);
    expect(add.height).toBeGreaterThanOrEqual(48);
    expect(add.width).toBeGreaterThanOrEqual(48);
    expect(add.x).toBeGreaterThanOrEqual(0);
    expect(add.x + add.width).toBeLessThanOrEqual(width);
    // The plus is drawn beside the words, on their row.
    const plus = (await page.getByRole('button', { name: 'Add an item' }).locator('svg').boundingBox()) as Box;
    expect(plus.y + plus.height / 2).toBeGreaterThan(add.y);
    expect(plus.y + plus.height / 2).toBeLessThan(add.y + add.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.close();
  });

  it('opens the full screen picker; a pick adds the 21st line in view with the cursor in its quantity, never back at the top', async () => {
    const page = await open(width);
    const before = await scrollY(page);
    expect(before).toBeGreaterThan(400);
    await page.getByRole('button', { name: 'Add an item' }).click();
    const screen = (await page.locator('.ip-screen').boundingBox()) as Box;
    expect(screen).toMatchObject({ x: 0, y: 0, width });
    await page.getByRole('combobox').fill('Test item 23');
    await page.getByRole('option').first().click();
    await page.locator('.ip-screen').waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.id === 'qty-20');
    expect(await page.locator('.line-card').count()).toBe(21);
    const box = (await page.locator('#qty-20').boundingBox()) as Box;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(HEIGHT);
    expect(await scrollY(page)).toBeGreaterThan(400);
    const last = (await page.locator('.line-card').last().boundingBox()) as Box;
    const add = (await page.getByRole('button', { name: 'Add an item' }).boundingBox()) as Box;
    expect(add.y).toBeGreaterThanOrEqual(last.y + last.height - 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.close();
  });

  it('closes on Back without adding, the page where it was and the cursor on the button', async () => {
    const page = await open(width);
    const before = await scrollY(page);
    await page.getByRole('button', { name: 'Add an item' }).click();
    await page.getByRole('button', { name: 'Back' }).click();
    await page.locator('.ip-screen').waitFor({ state: 'detached' });
    expect(await page.locator('.line-card').count()).toBe(20);
    await page.waitForFunction(() => document.activeElement?.textContent === 'Add an item');
    // The picker's own history step is taken off again; give it a moment, then the page has not moved.
    await page.waitForTimeout(300);
    expect(Math.abs((await scrollY(page)) - before)).toBeLessThanOrEqual(1);
    await page.close();
  });
});
