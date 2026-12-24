import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

// The one primary action of a screen (#508, issue #526, docs/ui-rules.md rule 6), the sale's bar made shared: on a phone a bar
// at the bottom of the screen, full width, over the bottom tabs, however short the page is (issue #1407), its button full width and carrying the live amount where
// there is one; from 720px it sits in the form under the last field. While it sticks its measured height is --bottom-bar on the
// page, so the toast rises above it and a field scrolled into view stops above it, without :has() and at any font size; it is
// cleared when the last bar goes. The look is .action-bar in src/app/ui/kit.css.

/** The bars on the page now. One alone is held to the bottom of a phone's screen (data-one-bar); two would lie on each other, so each then sticks in its place. */
let bars = 0;
/** How each of them says its height, so the one that stays says it again when another goes. */
const heights = new Set<() => void>();
function count(by: 1 | -1) {
  bars += by;
  document.documentElement.toggleAttribute('data-one-bar', bars === 1);
}

export function ActionBar({ children, className, testId, tour }: { children: ReactNode; className?: string; testId?: string; tour?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    count(1);
    return () => count(-1);
  }, []);
  useEffect(() => {
    const el = ref.current;
    const root = document.documentElement;
    if (!el) return;
    const measure = () => {
      if (['sticky', 'fixed'].includes(getComputedStyle(el).position)) root.style.setProperty('--bottom-bar', `${Math.ceil(el.getBoundingClientRect().height)}px`);
      else root.style.removeProperty('--bottom-bar');
    };
    heights.add(measure);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      heights.delete(measure);
      root.style.removeProperty('--bottom-bar');
      heights.forEach((again) => again());
    };
  }, []);
  return (
    <div ref={ref} className={className ? `action-bar ${className}` : 'action-bar'} data-testid={testId} data-tour={tour}>
      {children}
    </div>
  );
}
