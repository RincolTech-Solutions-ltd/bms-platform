import type { Page } from 'playwright';
import { expect } from 'vitest';
import { openLayout, settle } from './open';

// The checks of the invite link warning (issue #1112), shared by invite-link-box.layout.test.ts (Chromium) and
// invite-link-box.webkit.layout.test.ts (WebKit as an iPhone), so both engines measure the same things. The box is a flex row
// (.alert), so its words, the bold expiry date and the words after it used to stand as three narrow columns side by side. Now
// the words are one block that reads top to bottom: every line follows the one before it, on a phone the date sits on a line
// below the first, the words after it start at the left edge the first line starts at, the words fill the box, and an icon,
// when the alert has one, stands beside the first line. The page is layout/invite-link-box.html.

/** Opens the link box of `kind` on `page` (already sized to `width`) at the text scale `font`, and checks its warning. */
export async function checkWarning(page: Page, width: number, kind: string, font: number): Promise<void> {
  const note = page.getByRole('note');
  await openLayout(page, `layout/invite-link-box.html?kind=${kind}&font=${font}`, note);
  await settle(note);
  const m = await note.evaluate((box) => {
    const style = getComputedStyle(box);
    const inner = box.getBoundingClientRect();
    const contentLeft = inner.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
    const contentRight = inner.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
    const date = box.querySelector('strong') as HTMLElement;
    // Every line box of the words, in reading order: the first line, the line with the date, the lines after it.
    // Text nodes only: a range over the whole box also returns the boxes of the elements inside it.
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    const lines: DOMRect[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      lines.push(...[...range.getClientRects()].filter((r) => r.width > 0));
    }
    const first = lines[0] as DOMRect;
    const last = lines[lines.length - 1] as DOMRect;
    // Reading order: each line box starts on the line of the one before it, after it, or on a lower line at the left edge.
    const inOrder = lines.every((r, i) => {
      const prev = lines[i - 1];
      if (!prev) return true;
      const sameLine = Math.abs(r.top - prev.top) <= 2 && r.left >= prev.right - 1;
      return sameLine || (r.top >= prev.bottom - 2 && Math.abs(r.left - first.left) <= 1);
    });
    const words = [...lines].reduce((a, r) => ({ left: Math.min(a.left, r.left), right: Math.max(a.right, r.right) }), { left: Infinity, right: -Infinity });
    const icon = getComputedStyle(box, '::before').content;
    return {
      contentLeft, contentRight,
      firstTop: first.top, firstLeft: first.left, lastLeft: last.left, lastBottom: last.bottom,
      inOrder,
      dateTop: date.getBoundingClientRect().top,
      wordsLeft: words.left, wordsRight: words.right,
      hasIcon: icon !== 'none' && icon !== 'normal',
      boxRight: inner.right,
      scroll: document.documentElement.scrollWidth,
    };
  });
  expect(m.inOrder, 'every line follows the one before it, never a column beside it').toBe(true);
  // On the phone the date is on a line under the first one, never beside it in a column of its own.
  if (width < 720) expect(m.dateTop, 'the date sits below the first line').toBeGreaterThan(m.firstTop + 4);
  // The words after the date wrap back to the left edge the first line starts at.
  expect(Math.abs(m.lastLeft - m.firstLeft), 'the last line starts under the first').toBeLessThanOrEqual(1);
  expect(m.lastBottom, 'the words end below the date').toBeGreaterThan(m.dateTop);
  // The words use the width of the box, not a third of it.
  expect(m.wordsRight - m.wordsLeft, 'the words fill the box').toBeGreaterThan((m.contentRight - m.contentLeft) * 0.8);
  if (!m.hasIcon) expect(Math.abs(m.firstLeft - m.contentLeft), 'the words start at the box edge').toBeLessThanOrEqual(1);
  expect(m.boxRight).toBeLessThanOrEqual(width);
  expect(m.scroll, 'no sideways scroll').toBeLessThanOrEqual(width);
}
