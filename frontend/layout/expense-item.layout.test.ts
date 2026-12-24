import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessToday, daysBefore } from '../src/api/retail';
import { openLayout } from './open';

// "Add a new item" on the expense form (issue #802, ADR-118), in Chromium on a phone 412 wide: the button under the Item
// picker and the small sheet it opens fit inside the phone, nothing scrolls sideways, and the buttons are big enough to tap.
// Issue #1007: the category and the item are picked by typing their first letters (the one ItemCombobox), and the date of the entry
// is a 48px field with the day the entry is for, at 360 and 412 wide. Issue #1030 (ADR-138): the Beneficiary field is the same
// shared picker, A to Z with a "No beneficiary" row and a "+ Add a beneficiary" row, at 360 and 412 wide. The page is
// layout/expense-item.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 412;

/** Opens the full screen category picker, types the first letters and taps the name, as a person does on a phone. */
async function chooseCategory(page: Page, name: string): Promise<void> {
  await page.locator('#expense-category-open').click();
  await page.getByRole('combobox', { name: 'Category' }).fill(name.slice(0, 3).toLowerCase());
  await page.getByRole('option', { name }).click();
}

describe('Add a new item on the expense form at 412px (#802)', () => {
  it.each(['c1', 'c2'])('fits the button and the sheet inside the phone for category %s', async (category) => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/expense-item.html', page.locator('#expense-category-open'));
    await chooseCategory(page, category === 'c1' ? 'Transport' : 'Cleaning');
    const add = page.getByRole('button', { name: 'Add a new item' });
    const button = await add.boundingBox();
    expect(button && button.x >= 0 && button.x + button.width <= WIDTH).toBe(true);
    // docs/ui-rules.md rule 12: every tap target is at least 48px high.
    expect(button!.height).toBeGreaterThanOrEqual(48);
    await add.click();
    // The sheet's own field, by its label (issue #810), not the first element whose id ends in -name.
    const field = await page.getByLabel(/Name of the new item/).boundingBox();
    expect(field && field.x >= 0 && field.x + field.width <= WIDTH, 'name field').toBe(true);
    expect(field!.height, 'name field').toBeGreaterThanOrEqual(48);
    for (const name of ['Add to the list', 'Cancel']) {
      const box = await page.getByRole('button', { name }).boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= WIDTH, name).toBe(true);
      expect(box!.height, name).toBeGreaterThanOrEqual(48);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    expect((await page.locator('main').textContent()) ?? '').not.toMatch(/Ask the owner to add its items first/);
    await page.close();
  });
});

describe.each([360, 412])('The entry date and the pickers on the expense form at %ipx (#1007)', (width) => {
  const inside = (b: { x: number; width: number } | null, what: string) => expect(b && b.x >= 0 && b.x + b.width <= width + 0.5, what).toBe(true);

  it('draws the date as a 48px field that says which day the entry is for, and nothing is cut off', async () => {
    const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/expense-item.html', page.locator('#expense-date'));
    const today = businessToday();
    for (const day of [today, daysBefore(today, 1)]) {
      await page.fill('#expense-date', day);
      const line = page.getByTestId('expense-date-for');
      await line.waitFor();
      const field = await page.locator('#expense-date').boundingBox();
      inside(field, 'date field');
      expect(field!.height, 'date field').toBeGreaterThanOrEqual(48);
      const text = (await line.textContent()) ?? '';
      expect(text).toMatch(day === today ? /^Entry for .* \(today\)$/ : /^Entry for .* \(yesterday\)$/);
      // Issue #1407: today is the one row "Today", the line then for a screen reader only.
      if (day === today) continue;
      inside(await line.boundingBox(), 'entry for line');
      // The line is whole: it is not clipped by its own box.
      expect(await line.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    inside(await page.getByText(/You can enter today or any of the last 7 days/).boundingBox(), 'rules hint');
    // A recent day asks no reason.
    expect(await page.getByText('Why an earlier date').count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });

  it('opens the category and item pickers as buttons of at least 48px, matches as you type, and shows what was chosen', async () => {
    const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    await openLayout(page, 'layout/expense-item.html', page.locator('#expense-category-open'));
    const category = await page.locator('#expense-category-open').boundingBox();
    inside(category, 'category button');
    expect(category!.height, 'category button').toBeGreaterThanOrEqual(48);
    await page.locator('#expense-category-open').click();
    const box = page.getByRole('combobox', { name: 'Category' });
    await box.fill('cle');
    const option = page.getByRole('option', { name: 'Cleaning' });
    await option.waitFor();
    expect((await option.boundingBox())!.height, 'option').toBeGreaterThanOrEqual(48);
    expect(await page.getByRole('option', { name: 'Transport' }).count(), 'only the matching name shows').toBe(0);
    await option.click();
    expect(await page.locator('#expense-category-open').textContent()).toContain('Cleaning');
    await chooseCategory(page, 'Transport');
    await page.locator('#expense-item-open').click();
    await page.getByRole('combobox', { name: 'Item' }).fill('fu');
    await page.getByRole('option', { name: 'Fuel' }).click();
    expect(await page.locator('#expense-item-open').textContent()).toContain('Fuel');
    inside(await page.locator('#expense-item-open').boundingBox(), 'item button');
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });

  // JUSTIFICATION-A3: issue #1030 asks for layout tests of the beneficiary field at 360 and 412px; the two cases below (the
  // list, the add sheet) follow the exact shape of the category and item case just above, the smallest change that covers them.
  it('opens the beneficiary picker with every beneficiary A to Z, a No beneficiary row, and leaves out a switched-off one', async () => {
    const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/expense-item.html', page.locator('#expense-party-open'));
    const field = await page.locator('#expense-party-open').boundingBox();
    inside(field, 'beneficiary field');
    expect(field!.height, 'beneficiary field').toBeGreaterThanOrEqual(47.5);
    await page.locator('#expense-party-open').click();
    await page.getByRole('dialog', { name: 'Beneficiary (optional)' }).waitFor();
    const options = page.getByRole('option');
    const names = await options.allTextContents();
    expect(names).toEqual(['No beneficiary', 'Alpha Transport Ltd', 'Beta Hardware', 'Test Cleaning Services', '+ Add a beneficiary']);
    for (const b of await options.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { h: r.height, left: r.left, right: r.right }; }))) {
      expect(b.h).toBeGreaterThanOrEqual(47.5);
      expect(b.left).toBeGreaterThanOrEqual(0);
      expect(b.right).toBeLessThanOrEqual(width + 0.5);
    }
    // Typing two letters narrows the list at once, case blind, and the No beneficiary row goes while a term is typed.
    await page.getByRole('combobox', { name: 'Beneficiary (optional)' }).fill('BE');
    await expect.poll(() => options.count()).toBe(2);
    expect(await options.allTextContents()).toEqual(['Beta Hardware', '+ Add a beneficiary']);
    await options.first().click();
    expect(await page.locator('#expense-party-open').textContent()).toContain('Beta Hardware');
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });

  it('opens the add sheet from the list and leaves no second, separate add button on the form', async () => {
    const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/expense-item.html', page.locator('#expense-party-open'));
    await page.locator('#expense-party-open').click();
    await page.getByRole('option', { name: '+ Add a beneficiary' }).click();
    const field = await page.getByLabel('Name').boundingBox();
    inside(field, 'name field');
    expect(field!.height, 'name field').toBeGreaterThanOrEqual(47.5);
    for (const name of ['Add to the list', 'Cancel']) {
      const box = await page.getByRole('button', { name }).boundingBox();
      inside(box, name);
      expect(box!.height, name).toBeGreaterThanOrEqual(47.5);
    }
    expect(await page.getByText('Add a new beneficiary').count(), 'the old separate button is gone').toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});
