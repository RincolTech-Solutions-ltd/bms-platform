import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// The full screen item picker holds the whole list (issue #999, AppSheet's way): at 360 and 412 wide with the keyboard open (about
// 400px of the screen visible) the 5,000 items are listed before anything is typed, at least 5 rows are in view, each key filters
// in under 100ms (unslowed; with the CPU slowed 6 times only under 400ms, see the test), a tap still adds, and every row and the Back button are 48px targets.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const HEIGHT = 400;
type Box = { x: number; y: number; width: number; height: number };
const opener = (page: Page) => page.getByRole('button', { name: /by name, code or category/ });
const frames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function opened(width: number, keyboardOverTallViewport = false): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: keyboardOverTallViewport ? 800 : HEIGHT }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  if (keyboardOverTallViewport) {
    // Chrome Android: the keyboard shrinks only the visual viewport; a stand-in of 400 high on an 800 high layout viewport.
    await page.addInitScript((h) => {
      const target = new EventTarget();
      const vv = Object.assign(target, { height: h, offsetTop: 0, offsetLeft: 0, width: window.innerWidth, scale: 1, pageTop: 0, pageLeft: 0 });
      Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    }, HEIGHT);
  }
  await openLayout(page, 'layout/item-screen.html', opener(page));
  await opener(page).click();
  await page.getByRole('option').first().waitFor();
  await frames(page);
  return page;
}

describe.each([360, 412])('Item picker with the whole list at %ipx wide, keyboard open', (width) => {
  it('lists the items before anything is typed: at least 5 whole rows, each a 48px target, in a list of 5,000', async () => {
    const page = await opened(width);
    expect(await page.getByRole('combobox').inputValue()).toBe('');
    const list = (await page.locator('.ip-box .cb-pop').boundingBox()) as Box;
    const rows = await page.getByRole('option').all();
    expect(await rows[0]?.getAttribute('aria-setsize')).toBe('5000');
    let whole = 0;
    for (const row of rows) {
      const b = (await row.boundingBox()) as Box;
      expect(b.height).toBeGreaterThanOrEqual(48);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(width);
      if (b.y >= list.y - 0.5 && b.y + b.height <= list.y + list.height + 0.5) whole++;
    }
    expect(whole).toBeGreaterThanOrEqual(5);
    // Only the rows near the view are drawn, so 5,000 items are a short page for a cheap phone.
    expect(rows.length).toBeLessThan(40);
    const back = (await page.getByRole('button', { name: 'Back' }).boundingBox()) as Box;
    expect(back.height).toBeGreaterThanOrEqual(48);
    expect(back.width).toBeGreaterThanOrEqual(48);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.close();
  });

  it('shows the rows of the whole list after scrolling a long way, and the box stays at the top', async () => {
    const page = await opened(width);
    await page.locator('.ip-box .cb-pop').evaluate((el) => { el.scrollTop = 56 * 3000; });
    await frames(page);
    const first = await page.getByRole('option').first().getAttribute('aria-posinset');
    expect(Number(first)).toBeGreaterThan(2900);
    expect(await page.getByRole('option').count()).toBeLessThan(40);
    expect(((await page.locator('.ip-box .sb-field').boundingBox()) as Box).y).toBeLessThanOrEqual(0.5);
    await page.close();
  });

  it('filters on each key in under 100ms with 5,000 items, and still under 400ms with the CPU slowed 6 times, in any word order, and Add still works', async () => {
    const page = await opened(width);
    const cdp = await page.context().newCDPSession(page);
    // Each key is timed for the work it makes in the page: the filter and the render of the rows. React flushes a discrete input
    // event before dispatchEvent returns, so the list is already the new one. Paint is not in this time: headless CI paints in
    // software, several times slower than a phone's GPU, so a frame time there says nothing about a phone.
    const typeKeys = (word: string) => page.evaluate((keys) => {
      const input = document.querySelector('.ip-box input') as HTMLInputElement;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set as (v: string) => void;
      const took: number[] = [];
      let text = '';
      for (const ch of keys) {
        text += ch;
        const start = performance.now();
        set.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        took.push(performance.now() - start);
      }
      return took;
    }, word);
    const times = await typeKeys('bulb filler 4999');
    expect(Math.max(...times), times.map((t) => t.toFixed(1)).join(' ')).toBeLessThan(100);
    // The same keys again from an empty box with the CPU slowed 6 times. CI is itself a slow shared machine, so this is a loose
    // guard against a change that makes a key several times dearer, not a promise about a phone.
    await page.getByRole('combobox').fill('');
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    const slow = await typeKeys('bulb filler 4999');
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    expect(Math.max(...slow), slow.map((t) => t.toFixed(1)).join(' ')).toBeLessThan(400);
    await frames(page);
    expect(await page.getByRole('option').count()).toBe(1);
    expect(await page.getByRole('option').first().getAttribute('aria-setsize')).toBe('1');
    expect(await page.getByRole('option').first().innerText()).toContain('Filler bulb 4999');
    // A tap adds it, closes the screen.
    await page.getByRole('option').first().click();
    await page.locator('.ip-screen').waitFor({ state: 'detached' });
    expect(await page.evaluate(() => (window as unknown as { added: string[] }).added)).toEqual(['FLR-4999']);
    await page.close();
  });

  it('keeps the page whole when typing a word that matches nothing, and brings the list back when the box is cleared', async () => {
    const page = await opened(width);
    await page.getByRole('combobox').fill('zzzz');
    await frames(page);
    expect(await page.getByRole('option').count()).toBe(0);
    expect(await page.locator('.ip-box .cb-empty').innerText()).toContain('zzzz');
    await page.getByRole('combobox').fill('');
    await frames(page);
    expect(await page.getByRole('option').count()).toBeGreaterThanOrEqual(5);
    await page.close();
  });
});

describe.each([360, 412])('Item picker with the whole list at %ipx wide, keyboard over a tall layout viewport', (width) => {
  it('shows at least 5 whole rows above the keyboard before anything is typed', async () => {
    const page = await opened(width, true);
    const screen = (await page.locator('.ip-screen').boundingBox()) as Box;
    expect(screen.height).toBe(HEIGHT);
    const list = (await page.locator('.ip-box .cb-pop').boundingBox()) as Box;
    expect(list.y + list.height).toBeLessThanOrEqual(HEIGHT + 0.5);
    let whole = 0;
    for (const row of await page.getByRole('option').all()) {
      const b = (await row.boundingBox()) as Box;
      if (b.y >= list.y - 0.5 && b.y + b.height <= list.y + list.height + 0.5) whole++;
    }
    expect(whole).toBeGreaterThanOrEqual(5);
    await page.close();
  });
});
