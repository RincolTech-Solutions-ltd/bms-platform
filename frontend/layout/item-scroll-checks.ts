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
