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

async function open(width: number, backDelayMs = 0): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: HEIGHT }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  // A slow history traversal, as on a busy phone: back() takes this long to start, so the race is not left to chance.
  if (backDelayMs > 0) {
    await page.addInitScript((ms) => {
      const back = window.history.back.bind(window.history);
      window.history.back = () => { setTimeout(back, ms); };
    }, backDelayMs);
  }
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

// The keyboard models. Chrome Android 108+ resizes only the visual viewport for the keyboard (the layout viewport, and so 100dvh,
// stays tall), iOS Safari does the same; the viewport meta is left alone (the tab bar relies on that), so the screen sets its own height from
// the visual viewport. Here the layout viewport stays 800 high while a visual viewport of 400 stands in for the keyboard being open.
// A resize of the visual viewport is laid out by the next frame; measure after two.
const frames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

describe.each([360, 412])('Full screen item picker at %ipx wide, keyboard over a tall layout viewport', (width) => {
  it('ends above the keyboard: the screen is the visual viewport high and at least 5 rows are above its foot', async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    await page.addInitScript((h) => {
      const target = new EventTarget();
      const vv = Object.assign(target, { height: 800, offsetTop: 0, offsetLeft: 0, width: window.innerWidth, scale: 1, pageTop: 0, pageLeft: 0 });
      Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
      (window as unknown as { keyboard: (open: boolean) => void }).keyboard = (open) => {
        vv.height = open ? h : 800;
        target.dispatchEvent(new Event('resize'));
      };
    }, HEIGHT);
    await openLayout(page, 'layout/item-screen.html', page.getByRole('button', { name: /by name, code or category/ }));
    await page.getByRole('button', { name: /by name, code or category/ }).click();
    await page.getByRole('combobox').fill('test');
    await page.getByRole('option').first().waitFor();
    await page.evaluate(() => (window as unknown as { keyboard: (o: boolean) => void }).keyboard(true));
    await frames(page);
    const screen = (await page.locator('.ip-screen').boundingBox()) as Box;
    const state = await page.evaluate(() => `style=${(document.querySelector('.ip-screen') as HTMLElement).style.cssText} vv=${window.visualViewport?.height} inner=${window.innerHeight}`);
    expect(screen, state).toMatchObject({ y: 0, height: HEIGHT });
    // The list is clipped by the screen: the last row seen whole ends above the keyboard, and 5 rows are whole.
    const list = (await page.locator('.ip-box .cb-pop').boundingBox()) as Box;
    expect(list.y + list.height).toBeLessThanOrEqual(HEIGHT + 0.5);
    let whole = 0;
    for (const row of await page.getByRole('option').all()) {
      const b = (await row.boundingBox()) as Box;
      if (b.y + b.height <= list.y + list.height + 0.5) whole++;
    }
    expect(whole).toBeGreaterThanOrEqual(5);
    // The keyboard goes away: the screen is the whole height again.
    await page.evaluate(() => (window as unknown as { keyboard: (o: boolean) => void }).keyboard(false));
    await frames(page);
    const after = await page.evaluate(() => `style=${(document.querySelector('.ip-screen') as HTMLElement).style.cssText} vv=${window.visualViewport?.height} inner=${window.innerHeight}`);
    expect(((await page.locator('.ip-screen').boundingBox()) as Box).height, after).toBe(800);
    await page.close();
  });

  it('keeps every key of a scanner that types on right after a pick, in real Chromium', async () => {
    const page = await open(width);
    await page.getByRole('option').first().click();
    await page.locator('.ip-screen').waitFor({ state: 'detached' });
    // The cursor is on the opening button: the first key reopens the picker and the rest go into its box, 10ms apart.
    await page.keyboard.type('test', { delay: 10 });
    await page.waitForTimeout(400);
    expect(await page.locator('.ip-screen').count()).toBe(1);
    expect(await page.getByRole('combobox').inputValue()).toBe('test');
    await page.close();
  });

  it('keeps a reopened picker and the whole typed term when the history step of the close lands 120ms late', async () => {
    const page = await open(width, 120);
    await page.getByRole('option').first().click();
    await page.locator('.ip-screen').waitFor({ state: 'detached' });
    // Keys right after the pick reopen the picker and fill its box while the step of the close is still on its way.
    await page.keyboard.type('test', { delay: 10 });
    await page.waitForTimeout(500);
    expect(await page.locator('.ip-screen').count()).toBe(1);
    expect(await page.getByRole('combobox').inputValue()).toBe('test');
    await page.close();
  });
});
