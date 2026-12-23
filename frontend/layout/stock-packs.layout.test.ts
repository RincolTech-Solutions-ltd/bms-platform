import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// Stock in cartons and pieces laid out in Chromium (issue #650): Stock (one shop and All branches), Count stock and Move stock on a phone 360 wide, at the
// default and a large font size. The page never scrolls sideways, the quantity in packs and pieces wraps inside its cell, and on
// a count or a move line the two boxes, their labels, the 0 button and the total end inside the card, every box a full tap.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const WIDTH = 360;

describe.each([1, 2])('Stock in cartons and pieces at 360px, font scale %i', (font) => {
  // Since issue #1395 an item on a phone is one line, its packs beside or under the name and its pieces under In stock.
  it.each(['stock', 'all'])('%s fits the phone, the packs, the pieces and each shop inside their line', async (screen) => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/stock-packs.html?screen=${screen}&font=${font}`, page.getByText('46 half cartons and 23 pieces'));
    for (const line of await page.locator('.ps-line').all()) await line.click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    const parts = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.ps-list > li')].flatMap((item) => {
        const box = item.getBoundingClientRect();
        return [...item.querySelectorAll<HTMLElement>('.ps-note, .ps-figure > :not(.ps-figure-name), .ps-shops li')].map((e) => ({
          what: `${e.className} ${e.textContent ?? ''}`, left: e.getBoundingClientRect().left, right: e.getBoundingClientRect().right, item: { left: box.left, right: box.right },
        }));
      }),
    );
    expect(parts.some((p) => p.what.includes('1,127 pieces') || p.what.includes('1127 pieces'))).toBe(true);
    if (screen === 'all') expect(parts.some((p) => p.what.includes('Test Store Kampala Road'))).toBe(true);
    for (const p of parts) {
      expect(p.right, p.what).toBeLessThanOrEqual(p.item.right + 0.5);
      expect(p.left, p.what).toBeGreaterThanOrEqual(p.item.left - 0.5);
    }
    await page.close();
  });

  it.each(['count', 'move'])('%s fits the phone with both boxes inside the card', async (screen) => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, hasTouch: true, isMobile: true });
    const id = screen === 'count' ? 'count-p1' : 'tq-0';
    await openLayout(page, `layout/stock-packs.html?screen=${screen}&font=${font}`, page.locator(screen === 'count' ? '#count-row-p1' : `#${id}-packs`));
    if (screen === 'count') {
      await page.locator('#count-row-p1').click();
      await page.locator(`#${id}-packs`).fill('46');
      await page.locator(`#${id}`).fill('23');
    }
    await page.getByText('(1127 pieces)').waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    const parts = await page.evaluate((line) => {
      const card = document.getElementById(line)?.closest('.line-card');
      const box = card?.getBoundingClientRect();
      return {
        card: box ? { left: box.left, right: box.right } : null,
        parts: [...(card?.querySelectorAll<HTMLElement>('.count-part, .count-part > *, .count-entry button, .count-total') ?? [])].map((e) => {
          const r = e.getBoundingClientRect();
          return { what: `${e.tagName.toLowerCase()}.${e.className} ${e.id}`.trim(), left: r.left, right: r.right, height: r.height, over: e.scrollWidth - e.clientWidth, tag: e.tagName };
        }),
      };
    }, id);
    expect(parts.card).not.toBeNull();
    expect(parts.card?.right ?? Infinity).toBeLessThanOrEqual(WIDTH);
    expect(parts.parts.filter((p) => p.tag === 'INPUT')).toHaveLength(2);
    for (const p of parts.parts) {
      expect(p.right, p.what).toBeLessThanOrEqual((parts.card?.right ?? 0) + 0.5);
      expect(p.left, p.what).toBeGreaterThanOrEqual((parts.card?.left ?? 0) - 0.5);
      expect(p.over, p.what).toBeLessThanOrEqual(0);
      if (p.tag === 'INPUT' || p.tag === 'BUTTON') expect(p.height, p.what).toBeGreaterThanOrEqual(48);
    }
    await page.close();
  });
});

// Issue #1476: on a phone the item being counted stands alone, its field and both buttons on the first screen.
it.each([[360, 760], [412, 915]])('shows only the item being counted, and goes on in the order of the list, at %i by %i', async (width, height) => {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await openLayout(page, 'layout/stock-packs.html?screen=count', page.locator('#count-row-p1'));
  for (const row of await page.locator('[id^="count-row-"]').all()) expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
  await page.locator('#count-row-p1').click();
  const seen = () => page.locator('main, .nav-layout-main').first().innerText();
  expect(await seen()).toContain('Test bathing soap');
  expect(await seen()).not.toMatch(/Test juice|Test cable|Not counted yet/);
  expect(await page.locator('#count-p1-packs').evaluate((e) => e === document.activeElement), 'the cursor is in its count').toBe(true);
  const alone = page.getByTestId('count-alone');
  for (const target of await alone.locator('input, button').all()) {
    const box = await target.boundingBox();
    expect(box?.height ?? 0, await target.evaluate((e) => e.outerHTML.slice(0, 90))).toBeGreaterThanOrEqual(47.5);
    expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(width);
    expect((box?.y ?? Infinity) + (box?.height ?? 0), 'on the first screen').toBeLessThanOrEqual(height);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.locator('#count-p1').fill('5');
  await alone.getByRole('button', { name: 'Save and next' }).click();
  await page.locator('#count-p2').waitFor();
  expect(await seen()).not.toMatch(/Test bathing soap|Test cable/);
  await page.waitForTimeout(200);
  await page.goBack();
  await page.locator('#count-row-p2').waitFor();
  expect(await page.locator('#count-p1').inputValue()).toBe('5');
  await page.close();
});
