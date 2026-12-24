import { chromium, type Browser, type CDPSession, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkBigStepsHold, checkHoverHolds, checkKeysAndTypingMove, checkScrollUpHolds } from './item-scroll-checks';
import { openLayout } from './open';

// The full screen item picker holds the whole list (issue #999, AppSheet's way): at 360 and 412 wide with the keyboard open (about
// 400px of the screen visible) the 5,000 items are listed before anything is typed, at least 5 rows are in view, a tap still adds,
// and every row and the Back button are 48px targets.
//
// What the timing tests assert, exactly (the numbers are the work the PAGE does for one key, on a 5,000 item list, both paths):
//  - a key's work is the script, the style recalculation and the layout of the new rows, summed from Chromium's own counters
//    (CDP Performance.getMetrics) from just before the key to two animation frames after it, so the rows that the key made are
//    styled and laid out inside the number. Paint and compositing are NOT in it: headless CI paints in software, several times
//    slower than a phone's GPU, so a paint time there says nothing about a phone.
//  - the word is typed PASSES times from an empty box (16 keys), and the MEDIAN pass (chosen by its second-worst key, the same number gateKeys gates) is the one gated, by
//    gateKeys: the second-worst key of the 16 must be under the limit (so one outlier key is allowed) and the worst key under 2.5 times
//    the limit (a freeze guard). The limit is UNSLOWED_MS with the CPU at full speed and SLOWED_MS with the CPU slowed 4 times
//    (Emulation.setCPUThrottlingRate 4, a stand-in for a cheap Android phone, not a real one). On 3 Dec 2026 one key of 103.5ms among
//    fifteen between 3 and 68ms failed main on a busy CI machine, so the single worst key alone is no longer the gate. A change that
//    makes every key dearer, or two of three passes dearer, still fails.
//  - both paths are timed: the query cache path (screens with no offline copy) and the offline copy path of the sale screen
//    (?copy=1: an OfflineProvider holds the 5,000 items, the picker sorts and folds them itself when it mounts).
//  - the mount of the page with the offline copy (the sort and the folding of 5,000 items) is timed too, slowed 4 times, on MOUNTS fresh pages:
//    the best mount under MOUNT_MS and the worst under FREEZE_MS (issues #1166 and #1395).
//  The frame time to the second animation frame, paint included, is printed with the numbers but not asserted.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const HEIGHT = 400;
/** The worst key's work (script, style, layout) with the CPU at full speed, and slowed 4 times: measured on this suite, with headroom. */
const UNSLOWED_MS = 100;
const SLOWED_MS = 100;
/** The mount of the page with the offline copy of 5,000 items, CPU slowed 4 times. Issue #1166 (its last comment): one mount of
 *  1065.6ms failed #1162, which did not touch the picker, so the mount is timed on MOUNTS fresh pages. The median of them then
 *  failed three pull requests in one night on a busy runner, none of which touched the picker (550, 1055 and 1005ms on #1400): two
 *  of three mounts met other jobs. What this guards is the work the picker does, the same on every page, and a busy runner only
 *  ever adds to it, so the BEST mount is the nearest to that work and is gated under MOUNT_MS. In ten CI runs (20 readings) it was 189 to
 *  681ms, all but one under 470ms, so when it is over CLOSE_MS three more pages are timed before it is judged (review of #1424). The worst must stay under FREEZE_MS, a freeze guard. */
const MOUNT_MS = 750;
const FREEZE_MS = 2500;
const MOUNTS = 3;
/** A best mount over this, 90% of the limit, is timed on MOUNTS more pages; the limit itself never moves. */
const CLOSE_MS = 675;
/** Three slowed mounts of 5,000 items, or six, on top of the key passes: this one test gets twice the suite's 60s. */
const OFFLINE_COPY_TIMEOUT_MS = 120_000;
const SLOWDOWN = 4;
const PASSES = 3;
type Box = { x: number; y: number; width: number; height: number };
const opener = (page: Page) => page.getByRole('button', { name: /by name, code or category/ });
const frames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

/** Chromium's own counters of the page's main thread, in seconds. */
async function counters(cdp: CDPSession): Promise<Record<string, number>> {
  const { metrics } = (await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] };
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

/**
 * Types `word` one key at a time, the box starting empty. For each key: the work the page did from just before it to two animation
 * frames after it (script, style recalculation and layout, so the new rows are styled and laid out), and the frame time to the
 * second animation frame, paint included, which is only reported.
 */
async function keyWork(page: Page, word: string, slowdown: number): Promise<{ work: number[]; frame: number[] }> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: slowdown });
  const work: number[] = [];
  const frame: number[] = [];
  try {
    for (let n = 1; n <= word.length; n++) {
      const before = await counters(cdp);
      frame.push(
        await page.evaluate((text) => new Promise<number>((done) => {
          const input = document.querySelector('.ip-box input') as HTMLInputElement;
          const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set as (v: string) => void;
          const start = performance.now();
          set.call(input, text);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          requestAnimationFrame(() => requestAnimationFrame(() => done(performance.now() - start)));
        }), word.slice(0, n)),
      );
      const after = await counters(cdp);
      work.push((['ScriptDuration', 'RecalcStyleDuration', 'LayoutDuration'] as const).reduce((sum, k) => sum + ((after[k] ?? 0) - (before[k] ?? 0)), 0) * 1000);
    }
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await cdp.detach();
  }
  return { work, frame };
}

/** `keyWork` of the whole word PASSES times from an empty box: the median pass by its second-worst key (the number gateKeys gates), and the worst key of every pass. */
async function medianPass(page: Page, word: string, slowdown: number): Promise<{ work: number[]; frame: number[]; worsts: number[] }> {
  const passes: { work: number[]; frame: number[] }[] = [];
  for (let i = 0; i < PASSES; i++) {
    await page.getByRole('combobox').fill('');
    await frames(page);
    passes.push(await keyWork(page, word, slowdown));
  }
  const worst = (t: { work: number[] }) => Math.max(...t.work);
  const second = (t: { work: number[] }) => [...t.work].sort((a, b) => a - b)[t.work.length - 2] as number;
  const median = [...passes].sort((a, b) => second(a) - second(b))[Math.floor(passes.length / 2)] as { work: number[]; frame: number[] };
  return { ...median, worsts: passes.map(worst) };
}

/** What gateKeys asserts, exactly, for the 16 keys of "bulb filler 4999": the second-worst key is under `limit` (one outlier is allowed,
 *  a shared CI machine pauses on its own) and the worst key is under 2.5 times `limit` (a freeze). All the key times are in the message. */
const KEYS = 16;
function gateKeys(work: number[], limit: number): void {
  expect(work.length, 'the gate is written for the 16 keys of the typed word').toBe(KEYS);
  const sorted = [...work].sort((a, b) => a - b);
  const all = work.map((t) => t.toFixed(1)).join(' ');
  expect(sorted[KEYS - 2] as number, `second-worst key: ${all}`).toBeLessThan(limit);
  expect(sorted[KEYS - 1] as number, `worst key: ${all}`).toBeLessThan(limit * 2.5);
}

const report = (what: string, t: { work: number[]; frame: number[]; worsts: number[] }, slowdown: number) =>
  console.log(`${what}, CPU ${slowdown}x: worst key of each of ${PASSES} passes ${t.worsts.map((x) => x.toFixed(1)).join(' ')}ms; median pass: worst key work ${Math.max(...t.work).toFixed(1)}ms (script+style+layout), worst frame to 2nd rAF ${Math.max(...t.frame).toFixed(1)}ms (paint in, not gated); work per key ${t.work.map((x) => x.toFixed(0)).join(' ')}`);

async function opened(width: number, keyboardOverTallViewport = false, copy = false, slowBeforeLoad = 1, offline = false): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: keyboardOverTallViewport ? 800 : HEIGHT }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  if (keyboardOverTallViewport) {
    // Chrome Android: the keyboard shrinks only the visual viewport; a stand-in of 400 high on an 800 high layout viewport.
    await page.addInitScript((h) => {
      const target = new EventTarget();
      const vv = Object.assign(target, { height: h, offsetTop: 0, offsetLeft: 0, width: window.innerWidth, scale: 1, pageTop: 0, pageLeft: 0 });
      Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    }, HEIGHT);
  }
  if (slowBeforeLoad !== 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slowBeforeLoad });
  await openLayout(page, copy ? `layout/item-screen.html?copy=1${offline ? '&offline=1' : ''}` : 'layout/item-screen.html', opener(page));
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

  it('filters on each key in under 100ms of script, style and layout with 5,000 items, and under the same with the CPU slowed 4 times, in any word order, and Add still works', async () => {
    const page = await opened(width);
    const full = await medianPass(page, 'bulb filler 4999', 1);
    report(`query cache ${width}px`, full, 1);
    gateKeys(full.work, UNSLOWED_MS);
    const slow = await medianPass(page, 'bulb filler 4999', SLOWDOWN);
    report(`query cache ${width}px`, slow, SLOWDOWN);
    gateKeys(slow.work, SLOWED_MS);
    expect(await page.getByRole('option').count()).toBe(1);
    expect(await page.getByRole('option').first().getAttribute('aria-setsize')).toBe('1');
    expect(await page.getByRole('option').first().innerText()).toContain('Filler bulb 4999');
    // A tap adds it, closes the screen.
    await page.getByRole('option').first().click();
    await page.locator('.ip-screen').waitFor({ state: 'detached' });
    expect(await page.evaluate(() => (window as unknown as { added: string[] }).added)).toEqual(['FLR-4999']);
    await page.close();
  });

  it('on the sale screen\'s offline copy of 5,000 items: mounts in time (best of 3, or of 6 when close), lists them, and filters on each key under the same two gates', async () => {
    const mounts: number[] = [];
    for (let i = 0; i < MOUNTS || (i < 2 * MOUNTS && Math.min(...mounts) > CLOSE_MS); i++) {
      const slowPage = await opened(width, false, true, SLOWDOWN);
      mounts.push(await slowPage.evaluate(() => (window as unknown as { mountMs: number }).mountMs));
      await slowPage.close();
    }
    const sortedMounts = [...mounts].sort((a, b) => a - b);
    const bestMount = sortedMounts[0] as number;
    const medianMount = sortedMounts[Math.floor(mounts.length / 2)] as number;
    const worstMount = sortedMounts[mounts.length - 1] as number;
    const allMounts = mounts.map((t) => t.toFixed(0)).join(' ');
    console.log(`offline copy ${width}px: mount of the page, CPU slowed ${SLOWDOWN}x, ${mounts.length} pages: ${allMounts}ms; best ${bestMount.toFixed(0)}ms (limit ${MOUNT_MS}ms), median ${medianMount.toFixed(0)}ms, worst ${worstMount.toFixed(0)}ms (limit ${FREEZE_MS}ms)`);
    expect(bestMount, `best mount of ${mounts.length}: ${allMounts}`).toBeLessThan(MOUNT_MS);
    expect(worstMount, `worst mount of ${mounts.length}: ${allMounts}`).toBeLessThan(FREEZE_MS);
    const page = await opened(width, false, true);
    console.log(`offline copy ${width}px: mount of the page, full speed: ${(await page.evaluate(() => (window as unknown as { mountMs: number }).mountMs)).toFixed(0)}ms`);
    expect(await page.getByRole('option').first().getAttribute('aria-setsize')).toBe('5000');
    const full = await medianPass(page, 'bulb filler 4999', 1);
    report(`offline copy ${width}px`, full, 1);
    gateKeys(full.work, UNSLOWED_MS);
    const slow = await medianPass(page, 'bulb filler 4999', SLOWDOWN);
    report(`offline copy ${width}px`, slow, SLOWDOWN);
    gateKeys(slow.work, SLOWED_MS);
    expect(await page.getByRole('option').count()).toBe(1);
    expect(await page.getByRole('option').first().innerText()).toContain('Filler bulb 4999');
    await page.close();
  }, OFFLINE_COPY_TIMEOUT_MS);

  it('offline, on the sale screen\'s copy of 5,000 items: opens from the copy, lists them, filters, and a tap adds', async () => {
    const page = await opened(width, false, true, 1, true);
    expect(await page.getByRole('option').first().getAttribute('aria-setsize')).toBe('5000');
    await page.getByRole('combobox').fill('bulb filler 4999');
    await page.waitForFunction(() => document.querySelectorAll('[role=option]').length === 1);
    expect(await page.getByRole('option').first().innerText()).toContain('Filler bulb 4999');
    await page.getByRole('option').first().click();
    await page.locator('.ip-screen').waitFor({ state: 'detached' });
    expect(await page.evaluate(() => (window as unknown as { added: string[] }).added)).toEqual(['FLR-4999']);
    await page.close();
  });

  it('keeps the page whole when typing a word that matches nothing, and brings the list back when the box is cleared', async () => {
    const page = await opened(width);
    // A miss in the held list is confirmed with the server; this one has no such item either.
    await page.route('**/api/v1/retail/products**', (route) => route.fulfill({ json: { items: [] } }));
    await page.getByRole('combobox').fill('zzzz');
    await page.locator('.ip-box .cb-empty', { hasText: 'No item matches "zzzz"' }).waitFor();
    expect(await page.getByRole('option').count()).toBe(0);
    await page.getByRole('combobox').fill('');
    await frames(page);
    expect(await page.getByRole('option').count()).toBeGreaterThanOrEqual(5);
    await page.close();
  });
});

describe.each([360, 412])('Item picker with the whole list at %ipx wide, long item names (issue #1068)', (width) => {
  it('shows every name whole, wrapped: a two line row is taller and ends above the next row, and the figures stay under the name', async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    await openLayout(page, 'layout/item-screen.html?long=1', opener(page));
    await opener(page).click();
    await page.getByRole('option').first().waitFor();
    await page.getByRole('combobox').fill('sunbird flex');
    await page.waitForFunction(() => document.querySelectorAll('[role=option]').length === 3);
    await frames(page);
    const rows = await page.getByRole('option').evaluateAll((els) => els.map((el) => {
      const name = el.querySelector('.pr-name') as HTMLElement;
      const meta = el.querySelector('.cb-meta') as HTMLElement;
      const r = el.getBoundingClientRect();
      const n = name.getBoundingClientRect();
      const m = meta.getBoundingClientRect();
      const style = getComputedStyle(name);
      return { top: r.top, bottom: r.bottom, right: r.right, height: r.height, name: name.textContent, nameHeight: n.height, nameBottom: n.bottom, metaTop: m.top, metaBottom: m.bottom,
        lineHeight: parseFloat(style.lineHeight), cut: name.scrollWidth > name.clientWidth + 1 || style.textOverflow === 'ellipsis' || style.whiteSpace === 'nowrap' };
    }));
    expect(rows.map((r) => r.name?.replace(/ \(.*\)$/, '')).sort()).toEqual(['Black', 'Red', 'Yellow Green'].map((c) => `Test Brand / Sunbird Flex Coil 1.5mm x 50m - ${c}`));
    rows.forEach((r, i) => {
      expect(r.cut, `row ${i + 1} cuts its name`).toBe(false);
      // The name wraps onto two lines or more, and the row grows past the least row height to hold it and the figures.
      expect(r.nameHeight, `row ${i + 1}: the name is on two lines`).toBeGreaterThanOrEqual(r.lineHeight * 2 - 1);
      expect(r.height).toBeGreaterThan(56);
      expect(r.metaTop, `row ${i + 1}: the figures sit under the name`).toBeGreaterThanOrEqual(r.nameBottom - 0.5);
      expect(r.metaBottom, `row ${i + 1}: the figures are inside the row`).toBeLessThanOrEqual(r.bottom + 0.5);
      expect(r.right).toBeLessThanOrEqual(width + 0.5);
      const next = rows[i + 1];
      if (next) expect(r.bottom, `row ${i + 1} runs into row ${i + 2}`).toBeLessThanOrEqual(next.top + 0.5);
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.close();
  });
});

describe.each([360, 412])('Item picker with the whole list at %ipx wide, every name wrapped (#1087 review)', (width) => {
  it('keeps the top visible row still, within 1px, while climbing back up through rows not yet measured', async () => {
    const page = await browser.newPage({ viewport: { width, height: HEIGHT }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    await checkScrollUpHolds(page);
    await page.close();
  });

  it('keeps it still too after each big step up, put back before paint and within 1px once settled, with spacers that take no transition', async () => {
    const page = await browser.newPage({ viewport: { width, height: HEIGHT }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    await checkBigStepsHold(page, width);
    await page.close();
  });

  // Issue #1166: with a mouse, as a laptop has; the highlight a resting pointer moves must not move the list.
  it('does not move the list for a row the pointer rests on', async () => {
    const page = await browser.newPage({ viewport: { width, height: HEIGHT }, reducedMotion: 'reduce' });
    await checkHoverHolds(page);
    await page.close();
  });

  it('still brings an arrow key highlight into view, and typing starts the list at its top (review of #1237)', async () => {
    const page = await browser.newPage({ viewport: { width, height: HEIGHT }, reducedMotion: 'reduce' });
    await checkKeysAndTypingMove(page);
    await page.close();
  });
});

/** One frame of the fling. `drift`: how far the last frame's top row moved on screen beyond the browser's own scroll step (the
 *  change of scrollTop less what the list wrote); 0 while the put back holds the content, null when that row is no longer drawn.
 *  `puts`: the list's own scrollTop writes so far, the put backs. */
type FlingFrame = { row: number; into: number; blankTop: number; blankBottom: number; lifted: boolean; drift: number | null; puts: number };
type FlingWindow = { flingFrames: FlingFrame[]; flingStop: boolean; flingLifted: boolean };

/**
 * Issue #1091: a finger fling, as on the Android phones the pilot shop's staff use. The checks above scroll by script; this one sends real touch
 * events through CDP (Input.dispatchTouchEvent) to Chromium with touch emulation, so the browser itself turns the swipe into a
 * scroll and, after the finger lifts, a fling. Every name wraps, so the rows drawn on the way up measure taller than counted and
 * the list writes scrollTop to put its top row back while the fling runs. Read on every frame: the content only climbs (the top
 * row and how far into it the view starts never move back down), no blank space shows in the view, and the fling carries on for
 * rows after the finger lifts, so a put back does not stop it. The list's scrollTop writes are counted: at least one put back
 * runs after the lift, and on every frame the top row moves on screen exactly as the browser's own scroll step (within 1px), so a
 * skipped put back fails (review of #1093). Its first run found the content stepping back 2 to 4px during the
 * swipe: a row's border made it 1px shorter while it was the first drawn row, so heights changed as the window moved (search.css).
 */
async function checkTouchFling(page: Page, width: number): Promise<void> {
  await openLayout(page, 'layout/item-screen.html?wrap=1', opener(page));
  await opener(page).click();
  await page.getByRole('option').first().waitFor();
  await page.evaluate(async () => {
    const pop = document.querySelector('.cb-pop.ip-local') as HTMLElement;
    // Far down, where nothing has been drawn: the rows above are laid out from ROW_PX until they are measured.
    pop.scrollTop = 120_000;
    for (let i = 0; i < 10; i++) await new Promise((done) => requestAnimationFrame(done));
    const w = window as unknown as FlingWindow;
    w.flingFrames = [];
    w.flingStop = false;
    w.flingLifted = false;
    // The list's own scrollTop writes (the put backs) are counted and summed, so the browser's own scroll step can be told apart.
    const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop') as PropertyDescriptor;
    let puts = 0;
    let written = 0;
    Object.defineProperty(pop, 'scrollTop', {
      configurable: true,
      get() { return own.get?.call(this) as number; },
      set(v: number) {
        const before = own.get?.call(this) as number;
        own.set?.call(this, v);
        puts += 1;
        written += (own.get?.call(this) as number) - before;
      },
    });
    let last: { row: string | null; top: number; scrollTop: number } | null = null;
    const read = () => {
      const view = pop.getBoundingClientRect();
      const rows = [...pop.querySelectorAll<HTMLElement>('[role=option]')];
      const top = rows.find((r) => r.getBoundingClientRect().bottom > view.top + 0.5);
      const firstTop = rows[0]?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY;
      const lastBottom = rows.at(-1)?.getBoundingClientRect().bottom ?? Number.NEGATIVE_INFINITY;
      const scrollTop = pop.scrollTop;
      const was = last ? rows.find((r) => r.getAttribute('aria-posinset') === last?.row) : undefined;
      const drift = last && was ? was.getBoundingClientRect().top - last.top + (scrollTop - last.scrollTop - written) : null;
      written = 0;
      last = top ? { row: top.getAttribute('aria-posinset'), top: top.getBoundingClientRect().top, scrollTop } : null;
      w.flingFrames.push({
        row: Number(top?.getAttribute('aria-posinset') ?? 0),
        into: top ? view.top - top.getBoundingClientRect().top : 0,
        blankTop: Math.max(0, firstTop - view.top),
        blankBottom: Math.max(0, view.bottom - lastBottom),
        lifted: w.flingLifted,
        drift,
        puts,
      });
      if (!w.flingStop) requestAnimationFrame(read);
    };
    requestAnimationFrame(read);
  });
  const box = (await page.locator('.cb-pop.ip-local').boundingBox()) as Box;
  const cdp = await page.context().newCDPSession(page);
  const x = box.x + box.width / 2;
  let y = box.y + 40;
  // A quick swipe down (the list moves up): 12 moves of 22px, 8ms apart by their timestamps (the browser reads the speed from
  // them, whatever the delay in delivering them; a pause before the lift and it sees a finger at rest, with no fling), and the
  // finger lifts 8ms after the last move, at speed.
  const t0 = Date.now() / 1000;
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', i: number, points: { x: number; y: number }[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points, timestamp: t0 + i * 0.008 });
  await touch('touchStart', 0, [{ x, y }]);
  for (let i = 1; i <= 12; i++) {
    y += 22;
    await touch('touchMove', i, [{ x, y }]);
  }
  await touch('touchEnd', 13, []);
  await page.evaluate(() => { (window as unknown as FlingWindow).flingLifted = true; });
  // Until the fling has stopped: the view still for 15 frames running.
  const seen = await page.evaluate(async () => {
    const pop = document.querySelector('.cb-pop.ip-local') as HTMLElement;
    let last = pop.scrollTop;
    let still = 0;
    for (let n = 0; n < 600 && still < 15; n++) {
      await new Promise((done) => requestAnimationFrame(done));
      if (Math.abs(pop.scrollTop - last) < 0.5) still++;
      else {
        still = 0;
        last = pop.scrollTop;
      }
    }
    const w = window as unknown as FlingWindow;
    w.flingStop = true;
    return w.flingFrames;
  });
  const at = (i: number) => `${width}px, frame ${i}: ${JSON.stringify(seen.slice(Math.max(0, i - 3), i + 2))}`;
  seen.forEach((f, i) => {
    expect(f.row, at(i)).toBeGreaterThan(0);
    expect(f.blankTop, `${at(i)}: blank space at the top of the view`).toBeLessThanOrEqual(1);
    expect(f.blankBottom, `${at(i)}: blank space at the bottom of the view`).toBeLessThanOrEqual(1);
    // Review of #1093: the content holds still beyond the browser's own scroll step, so a skipped put back (content jumping
    // forward with the scroll by the growth of the rows above) fails too.
    if (f.drift !== null) expect(Math.abs(f.drift), `${at(i)}: the top row moved beyond the scroll`).toBeLessThanOrEqual(1);
    const prev = seen[i - 1];
    if (!prev) return;
    if (f.row === prev.row) expect(f.into, `${at(i)}: the content moved back down`).toBeLessThanOrEqual(prev.into + 1);
    else expect(f.row, `${at(i)}: the content moved back down`).toBeLessThan(prev.row);
  });
  const lift = seen.findIndex((f) => f.lifted);
  const first = seen[0] as FlingFrame;
  const lifted = seen[lift] as FlingFrame;
  const end = seen.at(-1) as FlingFrame;
  expect(lift, 'the finger lifted while frames were read').toBeGreaterThan(0);
  expect(first.row - lifted.row, `${width}px: the swipe moved the list up`).toBeGreaterThanOrEqual(1);
  expect(seen.filter((f) => f.drift !== null).length, `${width}px: the top row was followed from frame to frame`).toBeGreaterThan(seen.length / 2);
  expect(end.puts - lifted.puts, `${width}px: the list put its top row back during the fling, after the finger lifted`).toBeGreaterThanOrEqual(1);
  expect(lifted.row - end.row, `${width}px: the fling carried on after the finger lifted (rows ${first.row}, ${lifted.row}, ${end.row})`).toBeGreaterThanOrEqual(3);
}

describe.each([360, 412])('Item picker with the whole list at %ipx wide, a touch fling (issue #1091)', (width) => {
  it('flings up through rows not yet measured with no jump back, no blank space, and no stop when the top row is put back', async () => {
    const page = await browser.newPage({ viewport: { width, height: HEIGHT }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    await checkTouchFling(page, width);
    await page.close();
  });
});

describe.each([360, 412])('Offline sale picker at %ipx wide, long item names (issue #1072)', (width) => {
  // The offline sale and Count stock draw a row as .cb-text holding the name in an inline strong, the code, the figures (.cb-meta)
  // and a verb beside it. An inline strong has no scroll width of its own, so the cut is read on the .cb-text block.
  it('shows every name whole in a .cb-text row: it wraps, the row grows, the figures stay under it and the verb stays in the row', async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    await openLayout(page, 'layout/item-screen.html?long=1&picker=offline', opener(page));
    await opener(page).click();
    await page.getByRole('option').first().waitFor();
    await page.getByRole('combobox').fill('sunbird flex');
    await page.waitForFunction(() => document.querySelectorAll('[role=option]').length === 3);
    await frames(page);
    const rows = await page.getByRole('option').evaluateAll((els) => els.map((el) => {
      const text = el.querySelector('.cb-text') as HTMLElement;
      const name = el.querySelector('.cb-text strong') as HTMLElement;
      const meta = el.querySelector('.cb-meta') as HTMLElement;
      const verb = el.querySelector('.cb-verb') as HTMLElement;
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(text);
      // The name and code, from the top of the block to the figures, in lines.
      const lines = (meta.getBoundingClientRect().top - text.getBoundingClientRect().top) / parseFloat(style.lineHeight);
      return { top: r.top, bottom: r.bottom, right: r.right, height: r.height, name: name.textContent, lines, nameBottom: name.getBoundingClientRect().bottom,
        metaTop: meta.getBoundingClientRect().top, metaBottom: meta.getBoundingClientRect().bottom, verbRight: verb.getBoundingClientRect().right,
        cut: text.scrollWidth > text.clientWidth + 1 || style.textOverflow === 'ellipsis' || style.whiteSpace === 'nowrap' || getComputedStyle(name).whiteSpace === 'nowrap' };
    }));
    expect(rows.map((r) => r.name).sort()).toEqual(['Black', 'Red', 'Yellow Green'].map((c) => `Test Brand / Sunbird Flex Coil 1.5mm x 50m - ${c}`));
    rows.forEach((r, i) => {
      expect(r.cut, `row ${i + 1} cuts its name`).toBe(false);
      expect(r.lines, `row ${i + 1}: the name and code are on two lines`).toBeGreaterThanOrEqual(1.95);
      expect(r.height).toBeGreaterThan(56);
      expect(r.metaTop, `row ${i + 1}: the figures sit under the name`).toBeGreaterThanOrEqual(r.nameBottom - 0.5);
      expect(r.metaBottom, `row ${i + 1}: the figures are inside the row`).toBeLessThanOrEqual(r.bottom + 0.5);
      expect(r.verbRight, `row ${i + 1}: the verb is inside the row`).toBeLessThanOrEqual(r.right + 0.5);
      expect(r.right).toBeLessThanOrEqual(width + 0.5);
      const next = rows[i + 1];
      if (next) expect(r.bottom, `row ${i + 1} runs into row ${i + 2}`).toBeLessThanOrEqual(next.top + 0.5);
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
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
