import { useRouter } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { DRILL_EVENT, stepKey } from '../back';

// Where a page stands after a tap that changes it in place (issue #1783, docs/ui-rules.md rule 67). The router takes the page to its top on
// every step of the address, and a view opened in place is such a step (ADR-159), so a part far down a page has to say it stays.

/**
 * Keeps a part of a page in sight while its views change in the address. `goes` names what is open in it (a year, a shop): a new one is
 * read from the part's own top, right under the bars. `stays` names a switch that shows the same thing another way (Gross or Net):
 * the page does not move. On Back the page stands where the step it goes back to was left. The part carries the class `kept-part`.
 */
export function usePartInPlace(part: RefObject<HTMLElement>, goes: string, stays = ''): void {
  const router = useRouter({ warn: false });
  const now = useRef({ goes, stays });
  now.current = { goes, stays };
  useEffect(() => {
    let seen = now.current;
    let step = stepKey(window.history.state);
    // Where the page stood at the last tap, and where it was left at each step.
    let tapped: number | null = null;
    const left = new Map<string, number>();
    const onTap = () => {
      tapped = window.scrollY;
      if (step !== undefined && step !== stepKey(window.history.state)) left.set(step, tapped);
    };
    window.addEventListener(DRILL_EVENT, onTap);
    const drawn = router?.subscribe('onRendered', () => {
      const was = seen;
      const y = tapped;
      seen = now.current;
      tapped = null;
      step = stepKey(window.history.state);
      if (was.goes === seen.goes && was.stays === seen.stays) return;
      const before = y ?? (step === undefined ? undefined : left.get(step));
      if (before !== undefined && (y === null || was.goes === seen.goes)) window.scrollTo({ top: before, behavior: 'instant' });
      else part.current?.scrollIntoView?.({ block: 'start' });
    });
    return () => {
      window.removeEventListener(DRILL_EVENT, onTap);
      drawn?.();
    };
  }, [router, part]);
}

/**
 * What takes the place of a form once it is saved, and the next form after it, is read from its top: it is shorter than the form, and
 * the browser left the page wherever the press of Save was, with the title half under the top bar. `shown` is what was saved, or null;
 * where a page has several such steps (Count stock) it names the one on screen. A form in a card far down its page gives the card as
 * `part`, with the class `kept-part`: what takes its place is read from the top of the card (issue #1795, a repayment on a loan).
 */
export function useFromTheTop(shown: unknown, part?: RefObject<HTMLElement>): void {
  const view = typeof shown === 'string' ? shown : Boolean(shown);
  const was = useRef(view);
  useLayoutEffect(() => {
    if (was.current === view) return;
    was.current = view;
    if (part) part.current?.scrollIntoView?.({ block: 'start' });
    else window.scrollTo(0, 0);
  }, [view, part]);
}
