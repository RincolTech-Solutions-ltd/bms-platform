import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessToday, daysBefore } from '../src/api/retail';
import { openLayout, settle } from './open';

// The date of a savings entry (issue #1007, ADR-137) in Chromium at 360 and 412 wide: the date field is at least 48px, the line that
// says which day the entry is for and the rules hint fit, the cash summary link for a past day shows, and the reason picker opens as a
// 48px button. Nothing is cut off and nothing scrolls sideways. The page is layout/savings-date.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe.each([360, 412])('The savings date at %ipx', (width) => {
  const inside = (b: { x: number; width: number } | null, what: string) => expect(b && b.x >= 0 && b.x + b.width <= width + 0.5, what).toBe(true);

  it('fits the 48px date, the day it is for and the rules, for today and for yesterday', async () => {
    const page = await browser.newPage({ viewport: { width, height: 915 }, hasTouch: true, isMobile: true });
    await openLayout(page, 'layout/savings-date.html', page.locator('#savings-date'));
    const today = businessToday();
    for (const day of [today, daysBefore(today, 1)]) {
      await page.fill('#savings-date', day);
      const line = page.getByTestId('savings-date-for');
      await line.waitFor();
      const field = await page.locator('#savings-date').boundingBox();
      inside(field, 'date field');
      expect(field!.height, 'date field').toBeGreaterThanOrEqual(48);
      // Issue #1407: today is the one row "Today"; the line about the day shows once another is chosen.
      expect(await page.locator('.date-field-row .date-face-text').textContent()).toBe(day === today ? 'Today' : 'Yesterday');
      if (day !== today) {
        inside(await line.boundingBox(), 'entry for line');
        expect(await line.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
      await page.getByText(new RegExp(`Sold on ${Number(day.slice(8))} `)).waitFor();
    }
    inside(await page.getByText(/You can enter today or any of the last 7 days/).boundingBox(), 'rules hint');
    inside(await page.getByRole('link', { name: /Cash book for/ }).boundingBox(), 'cash summary link');
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });

  it('opens the reason picker as a button of at least 48px that fits', async () => {
    const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    await openLayout(page, 'layout/savings-date.html', page.locator('#savings-amount'));
    await page.fill('#savings-amount', '25000');
    await page.getByRole('button', { name: 'Add a reason (optional)' }).click();
    const button = await page.locator('#savings-reason-open').boundingBox();
    inside(button, 'reason button');
    expect(button!.height, 'reason button').toBeGreaterThanOrEqual(48);
    await page.locator('#savings-reason-open').click();
    await page.getByRole('combobox', { name: 'Reason (optional)' }).fill('slo');
    await page.getByRole('option', { name: 'Slow day' }).click();
    expect(await page.locator('#savings-reason-open').textContent()).toContain('Slow day');
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});

// Issue #1507: the date is one row at every width, and the unseen date input covers all of it, so a tap anywhere opens the calendar.
describe.each([[320, 200], [390, 100], [1366, 100], [1920, 100]])('The date row at %ipx with text at %i%', (width, text) => {
  it('is whole, at least 48px, and its tap area is the whole row', async () => {
    const page = await browser.newPage({ viewport: { width, height: 915 } });
    await openLayout(page, 'layout/savings-date.html', page.locator('#savings-date'));
    await page.evaluate((size) => { document.documentElement.style.fontSize = `${size}%`; }, text);
    await settle(page.locator('.date-field-row'));
    const row = (await page.locator('.date-field-row').boundingBox())!;
    const input = (await page.locator('#savings-date').boundingBox())!;
    expect(row.height, 'row').toBeGreaterThanOrEqual(48);
    expect(row.x >= 0 && row.x + row.width <= width, 'row on the screen').toBe(true);
    for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(input[side] - row[side]), `tap area ${side}`).toBeLessThanOrEqual(1.5);
    const name = (await page.locator('.date-field-row label').boundingBox())!;
    const day = (await page.locator('.date-face-text').boundingBox())!;
    expect(name.x + name.width <= day.x || name.y + name.height <= day.y + 0.5, 'the name and the day apart').toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});
