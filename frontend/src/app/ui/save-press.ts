import { useEffect, useRef } from 'react';

// A press leaves the box the person was in first (issue #1407, docs/ui-rules.md rule 10). Words said at that moment move what is pressed
// from under the finger or the mouse and the press is lost: the Save of the form, but also a button or a box of the next line, outside the
// card that says them (issue #1795). So what leaving a box would say waits until the press is over, wherever it began: it is said on the
// Save itself, right after any other click, or once the finger slid off or a scroll took the press over (the box was left after all).

const PRESSED = 'button, a, label, summary, input, select, textarea, [role="button"], [role="option"]';
// How long a click may take to follow the end of its press.
const CLICK_MS = 350;
const isSave = (at: EventTarget) => at instanceof Element && at.closest('button[type="submit"]') !== null;

/** `form`: the handlers of the <form>. `leave(say)`: says it now, or after a press that is under way. */
export function useSavePress(pressed?: () => void) {
  const pressing = useRef(false);
  const waiting = useRef<(() => void)[]>([]);
  const say = () => {
    pressing.current = false;
    waiting.current.splice(0).forEach((words) => words());
  };
  useEffect(() => {
    let press = new AbortController();
    let done: ReturnType<typeof setTimeout> | undefined;
    const over = () => { clearTimeout(done); press.abort(); say(); };
    // Save says them with the click, for a line's card as well, which it stands outside of. Any other press right after the click: the form
    // drawn anew in the middle of one puts a tick back before its own handler hears of it.
    const clicked = (e: MouseEvent) => { clearTimeout(done); if (e.target && isSave(e.target)) over(); else done = setTimeout(over); };
    const begin = (e: PointerEvent) => {
      over();
      // Only the main button presses: a right click is followed by no click.
      if (!(e.target instanceof Element) || e.button > 0) return;
      const on = e.target.closest(PRESSED) ?? e.target;
      pressing.current = true;
      press = new AbortController();
      const during = { capture: true, signal: press.signal };
      window.addEventListener('pointerup', (up) => {
        // A finger's events all go to where it went down, so what is under it now is asked of the page. Let go on what was pressed, a click follows.
        const at = document.elementFromPoint?.(up.clientX, up.clientY) ?? up.target;
        if (!(at instanceof Node && on.contains(at)) || on.matches(':disabled')) over();
        else done = setTimeout(over, CLICK_MS);
      }, during);
      window.addEventListener('pointercancel', over, during);
      window.addEventListener('click', clicked, during);
      // A key ends a press that never did (let go outside the window).
      window.addEventListener('keydown', over, during);
    };
    window.addEventListener('pointerdown', begin, true);
    return () => { clearTimeout(done); press.abort(); window.removeEventListener('pointerdown', begin, true); };
  }, []);
  const press = () => { say(); pressed?.(); };
  return {
    leave: (words: () => void) => { if (pressing.current) waiting.current.push(words); else words(); },
    form: {
      onSubmitCapture: press,
      onClickCapture: (e: { target: EventTarget }) => { if (isSave(e.target)) press(); },
    },
  };
}

type SaveForm = ReturnType<typeof useSavePress>['form'];

/** For a form with two of these: spread one after the other, the second would replace the first. Here both hear every event. */
export const bothForms = (one: SaveForm, two: SaveForm): SaveForm => ({
  onSubmitCapture: () => { one.onSubmitCapture(); two.onSubmitCapture(); },
  onClickCapture: (e) => { one.onClickCapture(e); two.onClickCapture(e); },
});
