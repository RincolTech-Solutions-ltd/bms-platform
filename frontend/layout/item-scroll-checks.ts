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

/** Where the row `id` sits below the view's top, read on each animation frame from `min` frames after the step until it reads the
 * same on two frames running (two rAFs with no movement). `early` is the reading `min` frames on, as a person scrolling sees it;
 * `settled` the one the list came to rest at, null when the row is no longer drawn; `frames` how many it took, at most `max` (then
 * `settled` is the last reading and `still` is false, which fails the check). */
const settledOffsetOf = (page: Page, id: string, min = 3, max = 60) =>
  page.evaluate(({ rowId, least, most }) => new Promise<{ early: number | null; settled: number | null; frames: number; still: boolean }>((done) => {
    const read = () => {
      const pop = document.querySelector('.cb-pop.ip-local') as HTMLElement;
      const row = document.getElementById(rowId);
      return row ? row.getBoundingClientRect().top - pop.getBoundingClientRect().top : null;
    };
    const seen: (number | null)[] = [];
    let early: number | null = null;
    const tick = () => {
      const now = read();
      seen.push(now);
      const n = seen.length;
      if (n === least) early = now;
      const still = n >= least + 2 && seen[n - 3] === seen[n - 2] && seen[n - 2] === now;
      if (still || n >= most) done({ early, settled: now, frames: n, still });
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), { rowId: id, least: min, most: max });

/**
 * Review of #1087, the second check: big steps (180px, several unmeasured rows at once), reading the top row at once in the same
 * task as the scroll. Under reduced motion base.css gives every element a 1ms transition; with the default transition-property of
 * all, a new spacer padding of the list became a transition and the old padding stayed in the layout until the next animation
 * frame, so the top row jumped by a row. That fix is asserted directly: the list's spacers take no transition.
 * Issue #1166: the top row used to be read a fixed three frames after each step, which failed now and then in WebKit on the hosted
 * runner (20px, 3px, 5px) on pull requests that did not touch the picker: on a busy machine the scroll event, the new rows, their
 * measurement and the put back do not always land inside three frames. So the row is read once it has stood still for two frames
 * running (from three frames on, at most 60), still within 1px of where it was. A jump the list never puts back still fails; a
 * reading three frames on that differs by more than 1px from the settled one is printed, so a jump a person could see for a frame
 * shows in the CI log.
 */
export async function checkBigStepsHold(page: Page, width: number): Promise<void> {
  const opener = page.getByRole('button', { name: /by name, code or category/ });
  await openLayout(page, 'layout/item-screen.html?wrap=1', opener);
  await opener.click();
  await page.getByRole('option').first().waitFor();
  await frames(page);
  const spacers = await page.evaluate(() => getComputedStyle(document.querySelector('.cb-pop.ip-local .cb-list') as HTMLElement).transitionProperty);
  expect(spacers, 'the spacers of the list take effect at once, with no transition (#1087 review)').toBe('none');
  // Far down, where nothing has been drawn: the rows there are laid out from ROW_PX until they are measured.
  await page.evaluate(() => { (document.querySelector('.cb-pop.ip-local') as HTMLElement).scrollTop = 120_000; });
  await frames(page, 6);
  const start = await scrollAndRead(page, 0);
  expect(start.height, 'the filler rows wrap, so they are taller than ROW_PX').toBeGreaterThan(56 + 4);
  // Up in steps, each one bringing rows that were never measured into the drawn window above the view.
  for (let step = 0; step < 12; step++) {
    const before = await scrollAndRead(page, -180);
    const { early, settled, frames: took, still } = await settledOffsetOf(page, before.id);
    const what = `${width}px, step ${step + 1}: the top row ${before.id} moved from ${before.offset} to ${settled} (${early} three frames on, settled after ${took} frames)`;
    if (early !== null && settled !== null && Math.abs(early - settled) > 1) console.log(`item scroll, ${what}: three frames on it was more than 1px from where it settled`);
    expect(settled, `${width}px, step ${step + 1}: the top row ${before.id} is still drawn`).not.toBeNull();
    expect(still, `${what}: it was still moving`).toBe(true);
    expect(Math.abs((settled ?? 0) - before.offset), what).toBeLessThanOrEqual(1);
  }
  const end = await scrollAndRead(page, 0);
  expect(end.scrollTop, 'the list really scrolled up').toBeLessThan(start.scrollTop);
}
