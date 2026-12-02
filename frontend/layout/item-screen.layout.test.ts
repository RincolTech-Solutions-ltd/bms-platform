import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// The full screen item picker on a phone (issue #996) at 360 and 412 wide with the keyboard open, about 400px of the screen
// visible: the box is at the very top with a 48px Back button, at least 5 result rows are in view, every row is a 48px target, the
// screen covers the staff bar and the title, and nothing scrolls sideways.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const HEIGHT = 400;

type Box = { x: number; y: number; width: number; height: number };

async function open(width: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: HEIGHT }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  await openLayout(page, 'layout/item-screen.html', page.getByRole('button', { name: /by name, code or category/ }));
  await page.getByRole('button', { name: /by name, code or category/ }).click();
  await page.getByRole('combobox').fill('test');
  await page.getByRole('option').first().waitFor();
  return page;
}

describe.each([360, 412])('Full screen item picker at %ipx wide, keyboard open', (width) => {
  it('shows at least 5 rows, each a 48px target, under a box fixed at the very top', async () => {
    const page = await open(width);
    const rows = await page.getByRole('option').all();
    let visible = 0;
    for (const row of rows) {
      const b = (await row.boundingBox()) as Box;
      expect(b.height).toBeGreaterThanOrEqual(48);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(width);
      if (b.y + b.height <= HEIGHT + 0.5) visible++;
    }
    const sizes = await page.evaluate(() => [...document.querySelectorAll(".ip-screen .sb-field, .ip-screen [role=option]")].slice(0, 6).map((e) => `${e.className}:${Math.round(e.getBoundingClientRect().y)}+${Math.round(e.getBoundingClientRect().height)}`));
    expect(visible, sizes.join(" ")).toBeGreaterThanOrEqual(5);
    const field = (await page.locator('.ip-box .sb-field').boundingBox()) as Box;
    expect(field.y).toBeLessThanOrEqual(0.5);
    const input = (await page.getByRole('combobox').boundingBox()) as Box;
    expect(input.y).toBeLessThan(16);
    expect(input.height).toBeGreaterThanOrEqual(48);
    const back = (await page.getByRole('button', { name: 'Back' }).boundingBox()) as Box;
    expect(back.height).toBeGreaterThanOrEqual(48);
    expect(back.width).toBeGreaterThanOrEqual(48);
    expect(back.x).toBeLessThan(16);
    await page.close();
  });

  it('covers the staff bar and the title and never scrolls sideways', async () => {
    const page = await open(width);
    const covered = await page.evaluate(() => {
      const bar = document.querySelector('.staff-bar') as HTMLElement;
      const r = bar.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + 4, r.y + 4);
      return top?.closest('.ip-screen') !== null;
    });
    expect(covered).toBe(true);
    const screen = (await page.locator('.ip-screen').boundingBox()) as Box;
    expect(screen).toMatchObject({ x: 0, y: 0, width, height: HEIGHT });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    // The list scrolls inside the screen: the last of 14 rows is reached without the box moving.
    await page.getByRole('option').last().scrollIntoViewIfNeeded();
    const field = (await page.locator('.ip-box .sb-field').boundingBox()) as Box;
    expect(field.y).toBeLessThanOrEqual(0.5);
    await page.close();
  });

  it('shows Out and Low as short badges on the row', async () => {
    const page = await open(width);
    const words = await page.locator('.ip-screen [data-testid="stock-warning"]').allInnerTexts();
    expect(words.map((w) => w.trim())).toEqual(['Out', 'Low']);
    await page.close();
  });
});
