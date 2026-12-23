import { useEffect, useRef } from 'react';

// Issue #1397: where a heading that stays in view sticks, under whatever already sticks above it (the top bar, and on a phone the
// search). One custom property on the root, --under-the-bars, holds it, so a change to the bars (issue #1395 slides the top bar
// away) is made here alone and every such heading follows: name a new sticky bar in BARS, or set the property itself.
// On a phone's list with ListHeader (issue #1395) it is the height of the whole header. Scrolled down, the header gets small and
// list-header.css shifts such a heading up by the same transform as the header's own rows, so the two move as one.

const BARS = ['.staff-bar', '.find-bar', '.lh-search', '.lh-chips', '.lh-heads', '.lh-where'];

/**
 * Keeps --under-the-bars at the height of the bars that stick, measured because they grow with the text. The bars are looked up at
 * each measure, never kept: a phone turned on its side gets the laptop's bars and new ones when it is turned back, while the heading
 * stays mounted throughout (review of #1400).
 */
export function useUnderTheBars(): void {
  const again = useRef<() => void>(() => undefined);
  useEffect(() => {
    const root = document.documentElement.style;
    let watched: HTMLElement[] = [];
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure());
    const measure = () => {
      const bars = BARS.flatMap((s) => document.querySelector<HTMLElement>(s) ?? []);
      if (bars.length !== watched.length || bars.some((b, i) => b !== watched[i])) {
        observer?.disconnect();
        bars.forEach((b) => observer?.observe(b));
        watched = bars;
      }
      const sticks = (b: Element) => getComputedStyle(b).position === 'sticky';
      // Under reduced motion the top bar scrolls away, and the line that names the shop has a place of its own (ListHeader).
      const away = !bars.some((b) => b.matches('.staff-bar') && sticks(b));
      const height = bars.filter((b) => sticks(b) || (away && b.matches('.lh-where'))).reduce((sum, b) => sum + b.getBoundingClientRect().height, 0);
      // One pixel under, so no row shows through between the two.
      root.setProperty('--under-the-bars', `${Math.max(0, Math.floor(height) - 1)}px`);
    };
    again.current = measure;
    measure();
    window.addEventListener('resize', measure);
    return () => {
      again.current = () => undefined;
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, []);
  // The screen swaps its bars in a render that draws the heading again too, after the resize was heard.
  useEffect(() => again.current());
}
