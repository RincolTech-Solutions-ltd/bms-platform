import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { BigAmount } from '../../components/Amounts';
import { guardBar } from './bar-guard';

// The one primary action of a screen (#508, issue #526, docs/ui-rules.md rule 6, ADR-229), the sale's bar made shared: a bar at the bottom
// of the screen, however short or long the page is (issues #1407, #1506), carrying the live amount where there is one (ActionWords). On a
// phone it is full width over the bottom tabs, its button too; beside the side menu it is as wide as the page and its button stands at the
// page's right edge. While it sticks its measured height is --bottom-bar on the
// page, so the toast rises above it and a field scrolled into view stops above it, without :has() and at any font size; it is
// cleared when the last bar goes. A main button that has just taken the place of another takes no press for a moment, so two quick
// taps never do two things (bar-guard.ts, ADR-229 point 8). The look is .action-bar in src/app/ui/kit.css.

/** The bars on the page now. One alone is held to the bottom of the screen (data-one-bar); two would lie on each other, so each then sticks in its place. */
let bars = 0;
/** How each of them says its height, so the one that stays says it again when another goes. */
const heights = new Set<() => void>();
function count(by: 1 | -1) {
  bars += by;
  document.documentElement.toggleAttribute('data-one-bar', bars === 1);
}

interface BarProps {
  children: ReactNode;
  className?: string;
  testId?: string;
  tour?: string;
  /** Which step the bar is at, for a page whose button keeps its words while a press does something else. */
  step?: string;
}

/** `aside`: another form on the page has the bar now, so these buttons stand in the page, plain, until it is done (one bar at a time). */
export function ActionBar({ aside = false, ...bar }: BarProps & { aside?: boolean }) {
  return aside ? <div className="cluster" data-testid={bar.testId} data-tour={bar.tour}>{bar.children}</div> : <Bar {...bar} />;
}

function Bar({ children, className, testId, tour, step }: BarProps) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    count(1);
    const end = ref.current ? guardBar(ref.current) : undefined;
    return () => {
      count(-1);
      end?.();
    };
  }, []);
  useEffect(() => {
    const el = ref.current;
    const root = document.documentElement;
    if (!el) return;
    let was = 0;
    const measure = () => {
      const { height, top } = el.getBoundingClientRect();
      const grew = height - was;
      was = height;
      if (!['sticky', 'fixed'].includes(getComputedStyle(el).position)) {
        root.style.removeProperty('--bottom-bar');
        return;
      }
      root.style.setProperty('--bottom-bar', `${Math.ceil(height)}px`);
      // The amount comes onto the button as it is typed; with large text that is a line more, which must not lie on the box being typed in.
      const typing = document.activeElement;
      const over = typing?.matches('input, textarea') && !el.contains(typing) ? typing.getBoundingClientRect().bottom - top : 0;
      if (over > 0 && over <= grew) window.scrollBy({ top: over + 8 });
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
    <div ref={ref} className={className ? `action-bar ${className}` : 'action-bar'} data-testid={testId} data-tour={tour} data-step={step}>
      {children}
    </div>
  );
}

/**
 * The buttons that answer a question a press has just opened in the page ("Sell below the buying price anyway"). They take no press for
 * the same moment as a new button in the bar, so a second tap, or a second Enter in a field, never answers what nobody has read.
 */
export function Answers({ children, className = 'cluster' }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (ref.current ? guardBar(ref.current, true) : undefined), []);
  return <div ref={ref} className={className} data-answers="">{children}</div>;
}

/** What the main button says: what it does and, once there is one, the amount of money it records (issue #1506). */
export function ActionWords({ children, amount }: { children: ReactNode; amount?: string }) {
  return (
    <>
      <span>{children}</span>
      {amount && <> <span className="action-amount"><BigAmount>{amount}</BigAmount></span></>}
    </>
  );
}
