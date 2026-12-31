import { useState, useSyncExternalStore } from 'react';

// When a form says what is wrong outside a Field (issue #1783, docs/ui-rules.md rule 10): never while the person types, always once they
// leave the box, press anything or send the form. One place knows whether a box is being typed in, for every form at once, so a sum
// over several boxes ("The total you typed is not the sum of the charges") waits as the words of one box do.

const TEXT = 'textarea, input:not([type=checkbox], [type=radio], [type=file], [type=date], [type=range], [type=button], [type=submit])';

let box: Element | null = null;
let pressing = false;
let watching = false;
const hearing = new Set<() => void>();

/** The box is left: every form draws what is wrong now. */
const leave = () => {
  if (box === null) return;
  box = null;
  hearing.forEach((hear) => hear());
};

function watch(): void {
  if (watching) return;
  watching = true;
  // Noted before the form hears of the letter, and told to nobody: the render of the new value reads it. A render of its own here would
  // put the old value back in the box, and the letter would be lost.
  document.addEventListener('input', (e) => { if (e.target instanceof Element && e.target.matches(TEXT)) box = e.target; }, true);
  // A press leaves the box before it is over: words said at that moment would move the button from under the finger, so they wait for
  // the click, or for the end of a press that made none (a scroll, a finger that slid off).
  document.addEventListener('focusout', () => { if (!pressing) leave(); }, true);
  document.addEventListener('pointerdown', () => { pressing = true; }, true);
  const over = () => window.setTimeout(() => {
    if (!pressing) return;
    pressing = false;
    if (box !== document.activeElement) leave();
  }, 500);
  document.addEventListener('pointerup', over, true);
  document.addEventListener('pointercancel', over, true);
  // A phone may leave the cursor in the box when a button is pressed, so the click counts as leaving it too. Told once the click is over:
  // a render before the form has read it would put a tick box back as it was, and the tick would be lost.
  document.addEventListener('click', (e) => {
    pressing = false;
    const typedIn = box;
    if (e.target !== typedIn) window.setTimeout(() => { if (box === typedIn) leave(); });
  }, true);
  document.addEventListener('submit', () => leave(), true);
}

const subscribe = (hear: () => void) => {
  watch();
  hearing.add(hear);
  return () => { hearing.delete(hear); };
};

/** Whether a box is being typed in now. */
const isTyping = () => box?.isConnected === true;

/**
 * What to say of `problem` now. While a box is typed in nothing new is said and what was said stays as it was; it goes as soon as
 * nothing is wrong. Take `aria-invalid` from it too, so the red edge comes with the words. The send button reads `problem` itself.
 */
export function useSaid(problem: string | null | undefined): string | null {
  const typing = useSyncExternalStore(subscribe, isTyping, () => false);
  const [said, setSaid] = useState<string | null>(typing ? null : (problem ?? null));
  const now = problem ? (typing ? said : problem) : null;
  if (now !== said) setSaid(now);
  return now;
}
