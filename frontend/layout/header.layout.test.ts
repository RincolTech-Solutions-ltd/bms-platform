import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The staff top bar laid out in Chromium (issues #603, #605, #631, #825). On a phone every page has the one-row bar since issue #1412
// (ADR-216): the way back, the menu, the shop, the sync sign only with news, and the account, whose menu holds Refresh, Find a screen
// and Ask. At 360, 390 and 412 wide, at the default and a large font size, no control overlaps another, each is a target of at least
// 48px, the shop's name is cut with an ellipsis inside its own space, and nothing scrolls sideways. On a laptop Refresh, Search and
// Ask are in the bar. The page is layout/header.html under the app's own stylesheets.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

type Box = { x: number; y: number; width: number; height: number };

/**
 * The characters of a title line a person sees: left of the nearest edge that clips it (its own box or an ancestor's with
 * overflow other than visible), of the chevron inside it, and of the ellipsis when it is cut.
 */
function visibleText(el: Element): string {
  const cut = el.scrollWidth > el.clientWidth;
  let right = Infinity;
  for (let box: Element | null = el; box && box !== document.body; box = box.parentElement) {
    if (getComputedStyle(box).overflowX !== 'visible') right = Math.min(right, box.getBoundingClientRect().right);
  }
  const chevron = el.querySelector('.top-title-chevron')?.getBoundingClientRect();
  if (chevron) right = Math.min(right, chevron.left);
  if (cut) {
    const probe = document.createElement('span');
    probe.textContent = '…';
    el.appendChild(probe);
    right -= probe.getBoundingClientRect().width;
    probe.remove();
  }
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let seen = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? '';
    for (let i = 0; i < text.length; i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      if (range.getBoundingClientRect().right > right + 0.5) return seen;
      seen += text[i];
    }
  }
  return seen;
}

// What a person must see of the name in "Store 1 140025 (BR1)", whose code stands beside or under it. At the default size, the first word and the start of the second. At font scale 2 (a
// phone's large text setting) the text doubles, and the accepted minimum is its first two letters ("St"); a third letter fits on one
// machine's fonts and not on CI's.
const MINIMUM: Record<number, RegExp> = { 1: /^Store 1/, 2: /^St/ };

// The sync sign in each state it can show: on a phone it is the dot and the number waiting alone, its name the words, and with nothing
// to say it is not there.
const SYNC: [sync: string, waiting: number, name: string | null, shows: string, failed?: number][] = [
  ['online', 0, null, ''],
  ['online', 3, 'Online, 3 waiting to sync', '3'],
  ['offline', 0, 'Offline', ''],
  ['offline', 3, 'Offline, 3 waiting to sync', '3'],
  ['syncing', 3, 'Syncing, 3 waiting to sync', '3'],
  // Issue #1762: how many failed, not how many wait.
  ['online', 3, '2 need attention, Online, 1 waiting to sync', '2', 2],
  // Issue #1766: an expired sign-in is never a green dot, and what a manager discarded has the sign too.
  ['online&signin=1', 3, 'Sign in again, Online, 3 waiting to sync', '3'],
  ['online&gone=1', 1, 'Online, 1 discarded', '1'],
];

/** Every target of the bar: on screen, 48px each way, at least 7.5px (8 less rounding) from the next, in the order Tab takes. */
async function checkTargets(page: Page, width: number) {
  const targets = await page.locator('.staff-bar-top :is(button, a.btn)').evaluateAll((els) =>
    els.map((el) => ({ name: el.className, r: el.getBoundingClientRect() })).filter((t) => t.r.width > 0).map((t) => ({ name: t.name, x: t.r.x, y: t.r.y, right: t.r.right, bottom: t.r.bottom })),
  );
  for (const [i, a] of targets.entries()) {
    expect(a.x, `${a.name} starts on screen`).toBeGreaterThanOrEqual(-0.5);
    expect(a.right, `${a.name} ends on screen`).toBeLessThanOrEqual(width + 0.5);
    expect(a.right - a.x, `${a.name} width`).toBeGreaterThanOrEqual(48);
    expect(a.bottom - a.y, `${a.name} height`).toBeGreaterThanOrEqual(48);
    for (const b of targets.slice(i + 1)) {
      expect(Math.max(b.x - a.right, a.x - b.right, b.y - a.bottom, a.y - b.bottom), `${a.name} to ${b.name}`).toBeGreaterThanOrEqual(7.5);
    }
  }
  const seen = [...targets].sort((a, b) => (Math.abs(a.y - b.y) > 4 ? a.y - b.y : a.x - b.x));
  expect(seen.map((t) => t.name)).toEqual(targets.map((t) => t.name));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  return targets.map((t) => t.name);
}

describe.each([360, 390, 412])('the one-row bar at %ipx wide', (width) => {
  describe.each([1, 2])('at font scale %i', (font) => {
    it.each(SYNC)('keeps the shop readable with the sync sign %s and %i waiting', async (sync, waiting, name, shows, failed = 0) => {
      const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
      const title = page.locator('.staff-bar-top .top-title-words');
      await openLayout(page, `layout/header.html?font=${font}&ask=1&sync=${sync}&waiting=${waiting}&failed=${failed}&branch=${encodeURIComponent('Store 1 140025')}`, title);
      const button = page.locator('.staff-bar-top .sync-button');
      if (name === null) expect(await button.count()).toBe(0);
      else {
        await button.waitFor();
        expect(await button.getAttribute('aria-label')).toBe(name);
        expect((await button.innerText()).trim()).toBe(shows);
      }
      // Read only once the fonts are in and what is asserted measures the same twice in a row (issue #775).
      await settle(title);
      await settle(page.locator('.staff-bar-top'));
      expect(await title.evaluate(visibleText)).toMatch(MINIMUM[font] ?? /^/);
      expect((await checkTargets(page, width)).length).toBe(name === null ? 3 : 4);
      await page.close();
    });

    it('cuts a long shop name inside its own space, and has the rest in the account menu', async () => {
      const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
      const title = page.locator('.staff-bar-top .top-title-words');
      await openLayout(page, `layout/header.html?font=${font}&ask=1`, title);
      await settle(page.locator('.staff-bar-top'));
      const cut = await title.evaluate((el) => ({ cut: el.scrollWidth > el.clientWidth, ellipsis: getComputedStyle(el).textOverflow, wrap: getComputedStyle(el).whiteSpace, over: el.getBoundingClientRect().right - (el.closest('.top-title')?.getBoundingClientRect().right ?? 0) }));
      expect(cut).toMatchObject({ cut: true, ellipsis: 'ellipsis', wrap: 'nowrap' });
      expect(cut.over).toBeLessThanOrEqual(0.5);
      for (const anchor of ['branch-picker', 'top-menu']) {
        const box = (await page.locator(`[data-tour="${anchor}"]`).first().boundingBox()) as Box;
        expect(box.width, `${anchor} is drawn`).toBeGreaterThan(0);
        expect(box.x + box.width, `${anchor} is on screen`).toBeLessThanOrEqual(width + 0.5);
      }
      await page.locator('.top-menu-button').click();
      const panel = page.locator('.top-menu-panel');
      for (const item of [panel.getByRole('button', { name: 'Refresh' }), panel.getByRole('button', { name: 'Find a screen' }), panel.getByRole('link', { name: /^How do I\.\.\.\?/ })]) {
        const box = (await item.boundingBox()) as Box;
        expect(box.height).toBeGreaterThanOrEqual(48);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      }
      await page.close();
    });
  });
});

// Issue #1526: two shops whose names differ only at the end must never look the same in the phone's bar, where a sale would go into the
// wrong one: the code always shows whole, with and without a page's Export in the bar, also in large text. A name has room for its
// first letters beside it, and a business of one shop, with nothing to tell apart, reads as before.
describe('the shop and its code in the bar of a phone', () => {
  const bar = async (width: number, font: number, more: string) => {
    const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
    const name = page.locator('.staff-bar-top .top-title-name');
    // Its box can be gone (display: contents), so the bar is what is waited for.
    await openLayout(page, `layout/header.html?font=${font}&ask=1${more}`, page.locator('.staff-bar-top .top-title'));
    if (more.includes('export=1')) await page.locator('.report-tools button').waitFor();
    await settle(page.locator('.staff-bar-top'));
    return { page, name };
  };
  const long = 'Test Shop Market Street ';

  describe.each([320, 360, 390])('at %ipx wide', (width) => {
    it.each([
      [1, 0, 'N1', 'S1'], [1, 1, 'N1', 'S1'], [1, 0, 'TESTSHOP21', 'TESTSHOP22'], [1, 1, 'TESTSHOP21', 'TESTSHOP22'], [2, 1, 'TESTSH2', 'TESTSH3'],
    ])('tells two long names apart, at font scale %i with Export %i, by %s and %s', async (font, exported, codeA, codeB) => {
      for (const [end, code] of [['North', codeA], ['South', codeB]]) {
        const { page, name } = await bar(width, font, `&export=${exported}&code=${code}&branch=${encodeURIComponent(long + end)}`);
        expect(await name.textContent()).toBe(`${long}${end} (${code})`);
        const at = await page.locator('.top-title-code').evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const text = range.getBoundingClientRect();
          const title = (el.closest('.top-title') as HTMLElement).getBoundingClientRect();
          const words = document.querySelector('.top-title-words') as HTMLElement;
          return { width: text.width, left: text.left - title.left, right: title.right - text.right, top: text.top - title.top, bottom: title.bottom - text.bottom, words: words.getBoundingClientRect().width, under: text.top - words.getBoundingClientRect().bottom, corner: parseFloat(getComputedStyle(el.closest('.top-title') as HTMLElement).borderBottomLeftRadius) };
        });
        // The title hides what is over its edge, so a control's round corner would cut the first letters.
        expect(at.corner, 'the corner of the title').toBeLessThanOrEqual(8);
        expect(at.width, 'the code is drawn').toBeGreaterThan(12);
        for (const side of ['left', 'right', 'top', 'bottom'] as const) expect(at[side], `the code is inside the bar's title: ${side}`).toBeGreaterThanOrEqual(-1);
        expect(at.words, 'the name keeps its first letters').toBeGreaterThanOrEqual(40);
        expect(at.under, 'the code covers no part of the name').toBeGreaterThanOrEqual(-6);
        await checkTargets(page, width);
        await page.close();
      }
    });

    // Issue #1876: Export says its word only where the name keeps its room also beside a sync sign: above 376px at normal text; below
    // that and in large text its sign, as before. One of the two, never both, and the name Export either way.
    it.each([1, 2])('draws Export as its word or its sign, at font scale %i', async (font) => {
      const { page } = await bar(width, font, `&export=1&code=S1&branch=${encodeURIComponent(`${long}South`)}`);
      const button = page.locator('.staff-bar-top [data-tour="report-export"]');
      expect(await button.getAttribute('aria-label')).toBe('Export');
      const drawn = await button.evaluate((el) => ({ word: (el.querySelector('.report-tool-word') as HTMLElement).getBoundingClientRect().width, sign: (el.querySelector('svg') as SVGElement).getBoundingClientRect().width }));
      const word = font === 1 && width > 376;
      expect(drawn.word > 1, 'the word').toBe(word);
      expect(drawn.sign > 1, 'the sign').toBe(!word);
      await page.close();
    });

    it('keeps the bar 60px high, and one line for the one shop of a business', async () => {
      const many = await bar(width, 1, `&export=1&code=S1&branch=${encodeURIComponent(`${long}South`)}`);
      expect((await many.page.locator('.staff-bar').boundingBox())?.height).toBeLessThanOrEqual(64);
      await many.page.close();
      const one = await bar(width, 1, '&export=1&shops=1&code=MS&branch=Main%20Shop');
      expect(await one.name.textContent()).toBe('Main Shop (MS)');
      expect(await one.page.locator('.top-title-code').count()).toBe(0);
      expect(await one.name.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('nowrap');
      await one.page.close();
    });
  });
});

// The sidebar takes 264px of a laptop, so 720px is the bar's tightest width: every control is inside it there too, as its icon.
describe.each([720, 1000, 1100, 1250])('the bar of a laptop at %ipx wide', (width) => {
  it.each([
    ['on', '1', 'How do I...?, New', 'online', 0],
    ['off', '0', 'How do I...?, New', 'online', 0],
    ['on', '1', 'How do I...?, New', 'syncing', 3],
    ['off', '0', 'How do I...?, New', 'offline', 3],
  ] as const)('has Refresh, Search and the one help button, with Ask BMS %s (%s), named %s, %s with %i waiting', async (_state, ask, name, sync, waiting) => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const button = page.locator('.staff-bar-top .help-open');
    await openLayout(page, `layout/header.html?ask=${ask}&sync=${sync}&waiting=${waiting}`, button);
    await settle(page.locator('.staff-bar-top'));
    expect(await button.getAttribute('aria-label')).toBe(name);
    expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const names = (await checkTargets(page, width)).join(' ');
    for (const part of ['back-arrow', 'sync-button', 'refresh-button', 'find-open', 'help-open', 'top-menu-button']) expect(names).toContain(part);
    expect(await page.getByRole('button', { name: 'Search' }).count()).toBe(1);
    await page.close();
  });
});

// Issue #1505: the trail shares that bar. Every name in it can be read: whole, or cut with an ellipsis after its first letters. Without
// room for all four it is the page above and this page, and at the bar's tightest the page above alone, since the title names the page.
describe('the breadcrumbs in the bar of a laptop', () => {
  const ALL = ['Home', 'Retail', 'Expenses', 'Add expense'];
  it.each([
    [720, 'online', 0, ['Expenses']],
    [720, 'syncing', 3, ['Expenses']],
    [800, 'online', 0, ['Expenses', 'Add expense']],
    [1000, 'online', 0, ALL],
    [1100, 'online', 0, ['Expenses', 'Add expense']],
    // The longest sync words, just where the controls show their words and where the bar first says how old the figures are.
    [1100, 'syncing', 3, ['Expenses']],
    [1250, 'syncing', 3, ['Expenses']],
    [1280, 'syncing', 3, ['Expenses', 'Add expense']],
    [1366, 'online', 0, ALL],
  ] as const)('can be read at %ipx wide, %s with %i waiting', async (width, sync, waiting, shown) => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const trail = page.locator('.staff-bar-trail');
    await openLayout(page, `layout/header.html?trail=1&ask=1&sync=${sync}&waiting=${waiting}`, trail.getByRole('link', { name: 'Expenses' }));
    await settle(page.locator('.staff-bar-top'));
    const crumbs = await trail.locator('li').evaluateAll((items) => items.map((li) => {
      const text = li.querySelector('.crumb-text, [aria-current]') as HTMLElement;
      const box = text.getBoundingClientRect();
      return { name: text.textContent, drawn: li.getBoundingClientRect().width > 1, width: box.width, right: box.right, cut: text.scrollWidth > text.clientWidth, display: getComputedStyle(text).display, ellipsis: getComputedStyle(text).textOverflow };
    }));
    const seen = crumbs.filter((c) => c.drawn);
    expect(seen.map((c) => c.name)).toEqual([...shown]);
    const room = (await trail.boundingBox()) as Box;
    for (const c of seen) {
      expect(c.right, `${c.name} is inside the trail`).toBeLessThanOrEqual(room.x + room.width + 0.5);
      // text-overflow draws nothing on a flex box, which is how four crumbs once read "Ho / R / Exp / Ad".
      expect(c, `${c.name} can show an ellipsis`).toMatchObject({ display: 'block', ellipsis: 'ellipsis' });
      if (c.cut) expect(c.width, `${c.name} keeps its first letters`).toBeGreaterThanOrEqual(48);
    }
    await checkTargets(page, width);
    await page.close();
  });
});

// Issue #1505: on a laptop the shop in use is named in the side menu alone, so two shops whose long names differ only at the end must
// never look the same there: a sale would go into the wrong one. The name takes two lines, cut in its middle when it is longer still, and
// the whole code follows its last word (issue #1526).
describe('the shop at the top of the side menu', () => {
  it.each([
    ['Test Shop Market Street ', 'North', 'N1', 'South', 'S1'],
    ['Test Shop Market Street Wholesale and Retail Building ', 'North', 'N1', 'South', 'S1'],
    ['Test Shop Market Street Wholesale and Retail Building ', 'North', 'TESTSHOP21', 'South', 'TESTSHOP22'],
  ] as const)('tells %s%s (%s) from %s (%s)', async (start, endA, codeA, endB, codeB) => {
    const drawn: string[] = [];
    for (const [end, code] of [[endA, codeA], [endB, codeB]] as const) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const row = page.locator('.side-nav .menu-shop-branch-name');
      await openLayout(page, `layout/header.html?code=${code}&branch=${encodeURIComponent(start + end)}`, row);
      await settle(row);
      expect(await row.getAttribute('title')).toBe(`${start}${end} (${code})`);
      // Its start, its end and the whole code are drawn, wherever the middle is cut.
      const text = (await row.textContent()) ?? '';
      expect(text.startsWith('Test Shop Market')).toBe(true);
      expect(text.endsWith(`${end} (${code})`)).toBe(true);
      // The space before the code is part of the code's element, so the two never touch.
      expect(await row.locator('.menu-shop-branch-code').textContent()).toBe(` (${code})`);
      drawn.push(text);
      const at = await row.evaluate((el) => {
        const ending = el.querySelector('.menu-shop-branch-code') as HTMLElement;
        const box = ending.getBoundingClientRect();
        const all = el.getBoundingClientRect();
        // The last letter of the name, which the code stands right after.
        const range = document.createRange();
        const words = el.firstChild as Text;
        range.setStart(words, words.length - 1);
        range.setEnd(words, words.length);
        const letter = range.getBoundingClientRect();
        const chevron = document.querySelector('.menu-shop-chevron')?.getBoundingClientRect().left ?? 264;
        // Every letter of the code: on one line, inside the name's box, so nothing hides a part of it.
        const codeText = document.createRange();
        codeText.selectNodeContents(ending);
        const letters = codeText.getBoundingClientRect();
        const cut = codeText.getClientRects().length !== 1 || letters.left < all.left - 0.5 || letters.right > all.right + 0.5 || letters.bottom > all.bottom + 2 || el.scrollWidth > el.clientWidth;
        return { lines: Math.round(all.height / parseFloat(getComputedStyle(el).lineHeight)), whole: !cut && ending.getClientRects().length === 1 && box.right <= chevron + 0.5 && box.width > 12, sameLine: Math.abs(letter.bottom - box.bottom) < 2, gap: box.left - letter.right };
      });
      expect(at.lines).toBe(2);
      expect(at.whole).toBe(true);
      if (at.sameLine) expect(at.gap).toBeLessThanOrEqual(8);
      await page.close();
    }
    expect(drawn[0]).not.toBe(drawn[1]);
  });
});

// JUSTIFICATION-A3: a new layout case for issue #763 (the offline banner at 360 and 412px) after the top bar cases it extends.
// Issue #763: offline, the banner under the bar is the page's one offline notice, with the time of the figures, wrapped inside
// the screen at the default and a large font size, and the bar's Refresh does not repeat it.
describe.each([360, 412])('the offline banner at %ipx wide', (width) => {
  it.each([1, 2])('fits at font scale %i as the only offline notice', async (font) => {
    const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
    const banner = page.locator('.offline-banner');
    await openLayout(page, `layout/header.html?font=${font}&sync=offline`, banner);
    await settle(banner);
    expect(await banner.count()).toBe(1);
    expect(await banner.textContent()).toMatch(/^You are offline\. You can still sell; your sales will send when you are back online\. Figures are from \d{1,2} [A-Z][a-z]{2} at \d\d:\d\d\.$/);
    const box = (await banner.boundingBox()) as Box;
    expect(box.x).toBeGreaterThanOrEqual(-0.5);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
    expect(await banner.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    // The time of the figures is said once on the page: not again beside Refresh or anywhere else.
    expect(await page.getByText(/Figures are from|Showing the figures/).count()).toBe(1);
    // One notice: the dot's own word Offline (ADR-067) is a status, not a second notice.
    expect(await page.getByText(/You are offline/).count()).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.close();
  });
});

// Issue #1766: the signs that somebody must act on, on the smallest phone and where they are words again, from 430px up to the laptop's bar.
describe.each([320, 430, 480, 719])('the signs that ask for somebody at %ipx', (width) => {
  describe.each([1, 2])('at font scale %i', (font) => {
    it.each([
      ['signin=1&waiting=3', 'Sign in again', '3'],
      ['failed=2&waiting=3', '2 need attention', '2'],
      ['gone=1&waiting=1', 'Online 1 discarded', '1'],
    ])('%s fits', async (state, words, number) => {
      const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
      const button = page.locator('.staff-bar-top .sync-button');
      await openLayout(page, `layout/header.html?font=${font}&ask=1&${state}&branch=${encodeURIComponent('Store 1 140025')}`, button);
      await settle(button);
      await settle(page.locator('.staff-bar-top'));
      // The parts with any width: the words where the screen is 26 letters wide, else the number.
      const parts = await button.locator('.sync-word, .sync-long, .sync-short, .sync-number').evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().width > 1).map((el) => el.textContent).join(' '));
      expect(parts).toBe(width >= 430 && width >= 26 * 16 * font ? words : number);
      // Nothing of the words is cut or runs over what stands beside the button.
      expect(await button.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect((await checkTargets(page, width)).length).toBe(4);
      // Something of the shop's name is still there.
      expect(await page.locator('.staff-bar-top .top-title-words').evaluate(visibleText)).toMatch(/^S/);
      await page.close();
    });
  });
});

// Issue #1762: the browser gives the focus of a sheet to its first button, which with large text is far below the heading that says what is wrong.
describe('the list of what waits on a small phone', () => {
  it.each([1, 2])('opens at its heading, font scale %i', async (font) => {
    const page = await browser.newPage({ viewport: { width: 320, height: 420 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/header.html?font=${font}&waiting=3&failed=2`, page.locator('.sync-button'));
    await page.locator('.sync-button').click();
    const sheet = page.locator('.sync-sheet');
    await settle(sheet);
    expect(await sheet.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('sync-title');
    expect(await sheet.evaluate((el) => el.scrollTop)).toBe(0);
    const [title, box] = [(await page.locator('#sync-title').boundingBox()) as Box, (await sheet.boundingBox()) as Box];
    expect(title.y).toBeGreaterThanOrEqual(box.y);
    expect(title.y + title.height).toBeLessThanOrEqual(420);
    await page.close();
  });
});
