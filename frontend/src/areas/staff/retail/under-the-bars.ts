import { useEffect } from 'react';

// Issue #1397: where a heading that stays in view sticks, under whatever already sticks above it (the top bar, and on a phone the
// search). One custom property on the root, --under-the-bars, holds it, so a change to the bars (issue #1395 slides the top bar
// away) is made here alone and every such heading follows: name a new sticky bar in BARS, or set the property itself.
// On a phone's list with ListHeader (issue #1395) it is the height of the whole header. Scrolled down, the header gets small and
// list-header.css shifts such a heading up by the same transform as the header's own rows, so the two move as one.

const BARS = ['.staff-bar', '.find-bar', '.lh-search', '.lh-chips', '.lh-heads', '.lh-where'];

/** Keeps --under-the-bars at the height of the bars that stick, measured because they grow with the text. */
export function useUnderTheBars(): void {
  useEffect(() => {
    const bars = BARS.flatMap((s) => document.querySelector<HTMLElement>(s) ?? []);
    const root = document.documentElement.style;
    const measure = () => {
      const sticks = (b: Element) => getComputedStyle(b).position === 'sticky';
      // Under reduced motion the top bar scrolls away, and the line that names the shop has a place of its own (ListHeader).
      const away = !bars.some((b) => b.matches('.staff-bar') && sticks(b));
      const height = bars.filter((b) => sticks(b) || (away && b.matches('.lh-where'))).reduce((sum, b) => sum + b.getBoundingClientRect().height, 0);
      // One pixel under, so no row shows through between the two.
      root.setProperty('--under-the-bars', `${Math.max(0, Math.floor(height) - 1)}px`);
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    bars.forEach((b) => observer?.observe(b));
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, []);
}
