import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkEnds } from './amount-checks';
import { openLayout, settle } from './open';

// Agent banking (issue #1878) on phones 360 and 412 wide, in normal and large text, light and dark: Today during the day and after the
// evening, the first page after one bank was added, the banks and networks, the days of a month and one day with both counts stay
// inside the phone, every amount on one line and every button and link inside the page. The review on a phone (#1878) adds: the answer
// is the page's key figure at the display size with its sign, a button's words stay on one line (two at most with large text), a name field starts level with the
// title, the days sit in the app's card, and the quiet "Kept apart" line stands apart from the last button. The page is layout/agency.html.

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const PAGES = [
  ['today', 'Count the evening'],
  ['closed', 'Put the count right'],
  ['first', 'Start counting'],
  ['lines', 'Stop using it'],
  ['days', 'Month'],
  ['day', 'Put the evening count right'],
] as const;

describe.each([
  [360, 1, 'light'],
  [360, 1.5, 'dark'],
  [412, 1, 'dark'],
  [412, 1.5, 'light'],
] as const)('agent banking at %spx, font scale %s, %s', (width, font, theme) => {
  for (const [name, ready] of PAGES) {
    it(`fits the phone on ${name}`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 760 }, hasTouch: true, isMobile: true });
      await openLayout(page, `layout/agency.html?page=${name}&font=${font}&theme=${theme}`, page.getByRole('button', { name: ready }).first());
      await settle(page.locator('main'));
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/agency-${name}-${width}-${font}-${theme}.png`, fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
      expect(await page.evaluate(checkEnds), 'amounts that do not end on one line').toEqual([]);
      const boxes = await page.locator('main button, main a').evaluateAll((all) => all.map((e) => {
        const r = e.getBoundingClientRect();
        // The lines the words take: the tops of the boxes of its text, a few pixels apart counted as one line.
        const tops: number[] = [];
        const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const range = document.createRange();
          range.selectNodeContents(n);
          for (const box of range.getClientRects()) if (box.width > 0 && !tops.some((t) => Math.abs(t - box.top) < 4)) tops.push(box.top);
        }
        return { text: e.textContent ?? '', left: r.left, right: r.right, height: r.height, lines: tops.length, isButton: e.tagName === 'BUTTON' };
      }));
      expect(boxes.length).toBeGreaterThan(1);
      for (const b of boxes.filter((x) => x.height > 0)) {
        expect(b.left, `${b.text} inside the phone`).toBeGreaterThanOrEqual(0);
        expect(b.right, `${b.text} inside the phone`).toBeLessThanOrEqual(width);
      }
      if (name === 'lines' || name === 'closed' || name === 'today') {
        for (const b of boxes.filter((x) => x.isButton && x.height > 0 && /Stop using it|Put the|Money in or out/.test(x.text))) {
          // With large text on a narrow phone a longer name may take a second line, never a third.
          expect(b.lines, `${b.text} on ${font > 1 ? 'two lines at most' : 'one line'}`).toBeLessThanOrEqual(font > 1 ? 2 : 1);
        }
      }
      await page.close();
    });
  }

  it('draws the answer as the key figure with its sign, and the Kept apart line well under the last button', async () => {
    const page = await browser.newPage({ viewport: { width, height: 760 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/agency.html?page=closed&font=${font}&theme=${theme}`, page.locator('.agency-answer'));
    const answer = await page.locator('.agency-answer').evaluate((e) => {
      const value = e.closest('.key-figure-value');
      const sign = e.querySelector('.agency-answer-icon svg')?.getBoundingClientRect();
      return { inFigure: !!value, size: parseFloat(getComputedStyle(value ?? e).fontSize), sign: sign ? sign.width : 0, right: e.getBoundingClientRect().left + e.scrollWidth, edge: value?.getBoundingClientRect().right ?? 0 };
    });
    expect(answer.inFigure).toBe(true);
    expect(answer.size, 'the answer at a display size').toBeGreaterThanOrEqual(24);
    expect(answer.sign, 'the sign beside the words').toBeGreaterThan(12);
    expect(answer.right, 'the words inside the page margin').toBeLessThanOrEqual(answer.edge + 1);
    const apart = await page.evaluate(() => {
      const line = document.querySelector('.agency-apart')?.getBoundingClientRect();
      const buttons = [...document.querySelectorAll('main .agency-actions button')].map((b) => b.getBoundingClientRect().bottom);
      return line && buttons.length ? line.top - Math.max(...buttons) : -1;
    });
    expect(apart, 'room between the last button and the Kept apart line').toBeGreaterThanOrEqual(24);
    await page.close();
  });

  it('starts each name field at the page edge, and draws the days in the app card', async () => {
    const page = await browser.newPage({ viewport: { width, height: 760 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/agency.html?page=lines&font=${font}&theme=${theme}`, page.getByRole('button', { name: 'Stop using it' }).first());
    // The field that adds a bank starts at the page's edge, where the title starts; every name field above it starts there too.
    const lefts = await page.evaluate(() => ({
      edge: document.querySelector('main [data-tour="agency-line-add"] input')?.getBoundingClientRect().left ?? -1,
      fields: [...document.querySelectorAll('main .agency-line input')].map((i) => i.getBoundingClientRect().left),
    }));
    expect(lefts.fields.length).toBe(2);
    for (const left of lefts.fields) expect(Math.abs(left - lefts.edge), 'name field level with the page edge').toBeLessThanOrEqual(2);
    await page.close();
    const days = await browser.newPage({ viewport: { width, height: 760 }, hasTouch: true, isMobile: true });
    await openLayout(days, `layout/agency.html?page=days&font=${font}&theme=${theme}`, days.getByRole('button', { name: /^Month/ }));
    expect(await days.locator('main .ui-card .row-list .list-row').count()).toBe(6);
    expect(await days.getByRole('button', { name: /Month before|Month after/ }).count()).toBe(0);
    await days.close();
  });
});
