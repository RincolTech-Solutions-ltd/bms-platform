import type { Page } from 'playwright';
import { expect } from 'vitest';
import { openLayout } from './open';

// The scroll check of the whole-list item picker (#1087 review, must-fix 1), shared by item-list.layout.test.ts (Chromium) and
// item-scroll.webkit.layout.test.ts (WebKit as an iPhone, opt in), so both engines run the same steps.
// The list counts a row it has not drawn as ROW_PX and keeps the row at the top of the view itself when rows above it are measured
// (ItemCombobox.tsx, issue #1072). Here every name wraps, so every row measures taller than counted: the list is moved far down,
// then climbed back up in small steps through rows never drawn. After each step the top visible row and how far the view starts
// into it are read at once, then again after the frames have settled (the scroll event, the new rows, their measurement and the
// put back); the two must be the same row within 1px. The list's scroll height must grow on the way up, which proves rows above
// the view were measured during the climb, so the put back really ran.

const STEP = 40;
const STEPS = 60;

type Top = { row: string | null; into: number };
type Step = { before: Top; after: Top; frames: number };

export async function checkScrollUpHolds(page: Page): Promise<void> {
  await openLayout(page, 'layout/item-screen.html?wrap=1', page.getByRole('button', { name: /by name, code or category/ }));
  await page.getByRole('button', { name: /by name, code or category/ }).click();
  await page.getByRole('option').first().waitFor();
  const pop = page.locator('.ip-box .cb-pop');
  const result = await pop.evaluate(async (el, { step, steps }) => {
    const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
    const top = (): Top => {
      const box = el.getBoundingClientRect();
      for (const li of el.querySelectorAll('[role=option]')) {
        const r = li.getBoundingClientRect();
        if (r.bottom > box.top + 0.5) return { row: li.getAttribute('aria-posinset'), into: box.top - r.top };
      }
      return { row: null, into: 0 };
    };
    // Waits until the top row reads the same on two frames running, so a late measurement cannot hide behind a fixed count.
    const settled = async (): Promise<number> => {
      let last = JSON.stringify(top());
      for (let n = 1; n <= 60; n++) {
        await frame();
        const now = JSON.stringify(top());
        if (now === last && n >= 4) return n;
        last = now;
      }
      return 60;
    };
    el.scrollTop = 56 * 2000;
    await settled();
    const startHeight = el.scrollHeight;
    const startRow = top().row;
    const out: Step[] = [];
    for (let i = 0; i < steps; i++) {
      el.scrollTop -= step;
      const before = top();
      const frames = await settled();
      out.push({ before, after: top(), frames });
    }
    return { anchor: getComputedStyle(el).overflowAnchor, startRow, startHeight, endHeight: el.scrollHeight, steps: out };
  }, { step: STEP, steps: STEPS });
  expect(Number(result.startRow), 'the list moved far down').toBeGreaterThan(1500);
  expect(result.endHeight, 'rows above the view were measured on the way up').toBeGreaterThan(result.startHeight + STEP);
  result.steps.forEach((s, i) => {
    const what = `step ${i + 1} up (overflow-anchor ${result.anchor}): ${JSON.stringify(s)}`;
    expect(s.before.row, what).not.toBeNull();
    expect(s.after.row, what).toBe(s.before.row);
    expect(Math.abs(s.after.into - s.before.into), what).toBeLessThanOrEqual(1);
  });
}

const frames = (page: Page, n = 3) =>
  page.evaluate((count) => new Promise<void>((done) => {
    let left = count;
    const tick = () => (--left <= 0 ? done() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  }), n);

/** Scrolls the list by `by` px (0 for none) and, in the same task, reads the row at the top of its view and how far its top is
 * below the view's top. One task, so no render of the list can come between the scroll and the reading. */
const scrollAndRead = (page: Page, by: number) =>
  page.evaluate((delta) => {
    const pop = document.querySelector('.cb-pop.ip-local') as HTMLElement;
    pop.scrollTop += delta;
    const view = pop.getBoundingClientRect();
    const rows = [...pop.querySelectorAll('[role=option]')] as HTMLElement[];
    const row = rows.find((r) => r.getBoundingClientRect().bottom > view.top + 1);
    return { id: row?.id ?? '', offset: (row?.getBoundingClientRect().top ?? 0) - view.top, scrollTop: pop.scrollTop, height: row?.getBoundingClientRect().height ?? 0 };
  }, by);

/** The height the list counts a row it has not drawn as (ItemCombobox.tsx). */
const ROW_PX = 56;
/** Issue #1166: two readings of the top row this close count as the same, so subpixel jitter cannot keep it from standing still. */
const STILL_PX = 0.5;
/** Issue #1166: how long one step may take to settle before the check fails it as still moving. */
const SETTLE_MS = 2000;
/** Issue #1166: how many of the 12 steps may read more than 1px from the settled place three frames on (a put back that landed
 * late). The race seen on the hosted runner hit one step of a climb; a late put back in the code, like WebKit's late observer
 * report of #1087, hits nearly every step, so more than this fails. */
const LATE_STEPS_MAX = 2;

/** Where the row `id` sits below the view's top, read on each animation frame from `min` frames after the step until it reads the
 * same, within STILL_PX, on three frames running (two rAFs with no movement), or until `ms` have passed. `early` is the reading
 * `min` frames on, as a person scrolling sees it, null when the row is not drawn then; `settled` the last reading, null when the row
 * is no longer drawn; `frames` how many frames it took and `waited` how many ms; `still` is false when the row was still moving
 * after `ms`, which fails the check. */
const settledOffsetOf = (page: Page, id: string, min = 3, ms = SETTLE_MS) =>
  page.evaluate(({ rowId, least, limit, near }) => new Promise<{ early: number | null; settled: number | null; frames: number; waited: number; still: boolean }>((done) => {
    const read = () => {
      const pop = document.querySelector('.cb-pop.ip-local') as HTMLElement;
      const row = document.getElementById(rowId);
      return row ? row.getBoundingClientRect().top - pop.getBoundingClientRect().top : null;
    };
    const same = (a: number | null | undefined, b: number | null | undefined) =>
      a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= near);
    const seen: (number | null)[] = [];
    let early: number | null = null;
    const began = performance.now();
    const tick = () => {
      const now = read();
      seen.push(now);
      const n = seen.length;
      if (n === least) early = now;
      const still = n >= least + 2 && same(seen[n - 3], seen[n - 2]) && same(seen[n - 2], now);
      const waited = performance.now() - began;
      if (still || (n >= least && waited >= limit)) done({ early, settled: now, frames: n, waited, still });
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), { rowId: id, least: min, limit: ms, near: STILL_PX });

/**
 * Review of #1087, the second check: big steps (180px, several unmeasured rows at once), reading the top row at once in the same
 * task as the scroll. Under reduced motion base.css gives every element a 1ms transition; with the default transition-property of
 * all, a new spacer padding of the list became a transition and the old padding stayed in the layout until the next animation
 * frame, so the top row jumped by a row. That fix is asserted directly: the list's spacers take no transition (a property of none
 * or a duration of 0s).
 * Issue #1166: the top row used to be read a fixed three frames after each step, which failed now and then in WebKit on the hosted
 * runner (20px, 3px, 5px) on pull requests that did not touch the picker: on a busy machine the scroll event, the new rows, their
 * measurement and the put back do not always land inside three frames. So each step now waits for a stable layout and is held to:
 *  - put back before paint (ADR-156): three frames on, the top row is still drawn and has moved less than ROW_PX. That fails a
 *    jump of a counted row or more (a spacer left over, a put back missing over several rows). A put back that lands late moves
 *    the row only by what the new rows above it measure over ROW_PX, which is often less than ROW_PX, so it does not fail this
 *    bound. It is caught by count instead: a step whose reading three frames on is more than 1px from the settled one is late,
 *    and more than LATE_STEPS_MAX late steps of the 12 fail the check (a late put back in the code is late on nearly every step);
 *  - once the row has stood still for two frames running (from three frames on, for at most SETTLE_MS), it is within 1px of where
 *    it was, the tolerance the issue keeps.
 * The late steps and the worst wait for a stable layout (frames and ms) are printed with each run, so repeated CI runs show whether
 * the race of #1166 is gone. One climb, as before: more climbs would only give a rare race more chances to fail the required check.
 */
export async function checkBigStepsHold(page: Page, width: number): Promise<void> {
  const opener = page.getByRole('button', { name: /by name, code or category/ });
  await openLayout(page, 'layout/item-screen.html?wrap=1', opener);
  await opener.click();
  await page.getByRole('option').first().waitFor();
  await frames(page);
  const spacers = await page.evaluate(() => {
    const style = getComputedStyle(document.querySelector('.cb-pop.ip-local .cb-list') as HTMLElement);
    return { property: style.transitionProperty, duration: style.transitionDuration };
  });
  expect(spacers.property === 'none' || spacers.duration.split(',').every((d) => parseFloat(d) === 0),
    `the spacers of the list take effect at once, with no transition (#1087 review): ${JSON.stringify(spacers)}`).toBe(true);
  // Far down, where nothing has been drawn: the rows there are laid out from ROW_PX until they are measured.
  await page.evaluate(() => { (document.querySelector('.cb-pop.ip-local') as HTMLElement).scrollTop = 120_000; });
  await frames(page, 6);
  const start = await scrollAndRead(page, 0);
  expect(start.height, 'the filler rows wrap, so they are taller than ROW_PX').toBeGreaterThan(ROW_PX + 4);
  // The element whose transition was read above is the one that carries the spacers, so that assertion is not vacuous.
  const spacerTop = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.cb-pop.ip-local .cb-list') as HTMLElement).paddingTop));
  expect(spacerTop, 'far down, .cb-list carries the spacer above the drawn rows').toBeGreaterThan(ROW_PX);
  const late: string[] = [];
  let worstFrames = 0;
  let worstMs = 0;
  // Up in steps, each one bringing rows that were never measured into the drawn window above the view.
  for (let step = 0; step < 12; step++) {
    const before = await scrollAndRead(page, -180);
    const { early, settled, frames: took, waited, still } = await settledOffsetOf(page, before.id);
    worstFrames = Math.max(worstFrames, took);
    worstMs = Math.max(worstMs, waited);
    const where = `${width}px, step ${step + 1}: the top row ${before.id}`;
    const what = `${where} moved from ${before.offset} to ${settled} (${early} three frames on, settled after ${took} frames, ${waited.toFixed(0)}ms)`;
    expect(early, `${where} is still drawn three frames on`).not.toBeNull();
    expect(Math.abs((early ?? 0) - before.offset), `${what}: three frames on it had moved a row, so it was not put back before paint`).toBeLessThan(ROW_PX);
    if (settled !== null && Math.abs((early ?? 0) - settled) > 1) late.push(what);
    expect(settled, `${where} is still drawn`).not.toBeNull();
    expect(still, `${what}: it was still moving after ${SETTLE_MS}ms`).toBe(true);
    expect(Math.abs((settled ?? 0) - before.offset), what).toBeLessThanOrEqual(1);
  }
  console.log(`item picker big steps ${width}px: worst wait for a stable layout ${worstFrames} frames, ${worstMs.toFixed(0)}ms (cap ${SETTLE_MS}ms); late put backs ${late.length} of 12 (at most ${LATE_STEPS_MAX})${late.length ? `: ${late.join('; ')}` : ''}`);
  expect(late.length, `steps more than 1px from where they settled three frames on, so put back late: ${late.join('; ')}`).toBeLessThanOrEqual(LATE_STEPS_MAX);
  const end = await scrollAndRead(page, 0);
  expect(end.scrollTop, 'the list really scrolled up').toBeLessThan(start.scrollTop);
}

/**
 * Issue #1166: a pointer resting over the list (a mouse, or WebKit's hover after a scroll, which the big steps above hit now and
 * then with the mouse left over the list by the opener's click) highlights the row under it. That highlight must not move the
 * list: it used to scroll the half-hidden top row into full view by its counted offset, between a scroll and its put back, so the
 * top row settled 18px to 63px off. Four times, the list is moved up and the pointer laid on the top row, which is partly hidden.
 */
export async function checkHoverHolds(page: Page): Promise<void> {
  const opener = page.getByRole('button', { name: /by name, code or category/ });
  await openLayout(page, 'layout/item-screen.html?wrap=1', opener);
  await opener.click();
  await page.getByRole('option').first().waitFor();
  // Review of #1237: an arrow key first, so the flag a key leaves is set; the pointer's highlight must clear it.
  // The screen's box takes focus on open, but WebKit's iPhone does not always give it to an autofocus: a keyboard user taps it.
  await page.getByRole('combobox').focus();
  await page.keyboard.press('ArrowDown');
  await frames(page, 3);
  expect(await page.locator('.cb-pop.ip-local [role=option][aria-selected=true]').count(), 'ArrowDown highlighted a row').toBe(1);
  await page.evaluate(() => { (document.querySelector('.cb-pop.ip-local') as HTMLElement).scrollTop = 120_000; });
  await frames(page, 6);
  for (let k = 0; k < 4; k++) {
    const before = await scrollAndRead(page, -150);
    await settledOffsetOf(page, before.id);
    const at = await page.evaluate(() => {
      const pop = document.querySelector('.cb-pop.ip-local') as HTMLElement;
      const view = pop.getBoundingClientRect();
      return { x: view.left + 40, y: view.top + 2, scrollTop: pop.scrollTop };
    });
    await page.mouse.move(at.x, at.y);
    await frames(page, 6);
    const after = await page.evaluate(() => (document.querySelector('.cb-pop.ip-local') as HTMLElement).scrollTop);
    expect(Math.abs(after - at.scrollTop), `hover ${k + 1}: the list moved from ${at.scrollTop} to ${after} for a row under the pointer`).toBeLessThanOrEqual(1);
  }
}

/**
 * Review of #1237: what still moves the list after #1166. Far down, an arrow key's highlight (the first row) brings its row into
 * view; typing starts the list again at its top, whatever was scrolled or highlighted before.
 */
export async function checkKeysAndTypingMove(page: Page): Promise<void> {
  const opener = page.getByRole('button', { name: /by name, code or category/ });
  await openLayout(page, 'layout/item-screen.html?wrap=1', opener);
  await opener.click();
  await page.getByRole('option').first().waitFor();
  const scrollTop = () => page.evaluate(() => (document.querySelector('.cb-pop.ip-local') as HTMLElement).scrollTop);
  await page.evaluate(() => { (document.querySelector('.cb-pop.ip-local') as HTMLElement).scrollTop = 120_000; });
  await frames(page, 6);
  await page.getByRole('combobox').focus();
  await page.keyboard.press('ArrowDown');
  await frames(page, 6);
  expect(await scrollTop(), 'ArrowDown far down brings the first row, now highlighted, into view').toBeLessThanOrEqual(1);
  const first = await page.evaluate(() => {
    const pop = document.querySelector('.cb-pop.ip-local') as HTMLElement;
    const row = pop.querySelector('[role=option][aria-selected=true]');
    return row ? row.getBoundingClientRect().top - pop.getBoundingClientRect().top : null;
  });
  expect(first, 'the highlighted row is drawn at the top of the view').not.toBeNull();
  expect(Math.abs(first ?? 99), 'the highlighted row is at the top of the view').toBeLessThanOrEqual(1);
  // The mouse then rests on a row and the list is scrolled far down again; typing starts it at the top.
  const box = await page.locator('.cb-pop.ip-local').boundingBox();
  await page.mouse.move((box?.x ?? 0) + 40, (box?.y ?? 0) + 80);
  await page.evaluate(() => { (document.querySelector('.cb-pop.ip-local') as HTMLElement).scrollTop = 120_000; });
  await frames(page, 6);
  await page.keyboard.type('test');
  await page.getByRole('option').first().waitFor();
  await frames(page, 6);
  expect(await scrollTop(), 'typing starts the list again at its top').toBeLessThanOrEqual(1);
}
