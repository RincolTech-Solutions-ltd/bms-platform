import { useRef } from 'react';

// A press of Save leaves the box the person was in first (issue #1407, docs/ui-rules.md rule 10). Words said at that moment move the
// button from under the finger and the press is lost, so a form keeps what leaving a box would say until the press is over: it says it
// on the press itself, or once the finger slid off Save or a scroll took it over (the box was left after all).

const onSave = (e: { target: EventTarget }) => (e.target instanceof Element ? e.target.closest('button[type="submit"]') : null);

/** `form`: the handlers of the <form>. `leave(say)`: says it now, or after a press of Save that is under way. */
export function useSavePress(pressed?: () => void) {
  const pressing = useRef(false);
  const waiting = useRef<(() => void)[]>([]);
  const say = () => {
    pressing.current = false;
    waiting.current.splice(0).forEach((words) => words());
  };
  const watch = (save: Element) => {
    const stop = new AbortController();
    const end = (e: PointerEvent) => {
      stop.abort();
      // A finger's events all go to where it went down, so what is under it now is asked of the page.
      const at = document.elementFromPoint?.(e.clientX, e.clientY) ?? e.target;
      if (e.type === 'pointerup' && at instanceof Node && save.contains(at) && !(save as HTMLButtonElement).disabled) return;
      say();
    };
    window.addEventListener('pointerup', end, { capture: true, signal: stop.signal });
    window.addEventListener('pointercancel', end, { capture: true, signal: stop.signal });
  };
  const press = () => { say(); pressed?.(); };
  return {
    leave: (words: () => void) => { if (pressing.current) waiting.current.push(words); else words(); },
    form: {
      onPointerDownCapture: (e: { target: EventTarget }) => { const save = onSave(e); pressing.current = save !== null; waiting.current = []; if (save) watch(save); },
      // A key ends a press that never did (let go outside the window).
      onKeyDownCapture: say,
      onSubmitCapture: press,
      onClickCapture: (e: { target: EventTarget }) => { if (onSave(e)) press(); },
    },
  };
}

type SaveForm = ReturnType<typeof useSavePress>['form'];

/** For a form with two of these: spread one after the other, the second would replace the first. Here both hear every event. */
export const bothForms = (one: SaveForm, two: SaveForm): SaveForm => ({
  onPointerDownCapture: (e) => { one.onPointerDownCapture(e); two.onPointerDownCapture(e); },
  onKeyDownCapture: () => { one.onKeyDownCapture(); two.onKeyDownCapture(); },
  onSubmitCapture: () => { one.onSubmitCapture(); two.onSubmitCapture(); },
  onClickCapture: (e) => { one.onClickCapture(e); two.onClickCapture(e); },
});
