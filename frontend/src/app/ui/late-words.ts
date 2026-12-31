import { useState, type FocusEvent, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { useSavePress } from './save-press';

// When a form says what is wrong outside a Field (issue #1783, docs/ui-rules.md rule 10): words wait only while the person is typing in
// the very box they are about. Everything else is said at once: a scan, the plus and minus buttons, a change made elsewhere, another
// box's problem. Leaving the box, Enter in it or a press of a button says them.

/** The box being typed in, by its id, and what the form, or the card round the boxes, listens with. */
export interface TypedBox {
  box: string | null;
  on: ReturnType<typeof useSavePress>['form'] & {
    onInput: (e: FormEvent) => void;
    onBlur: (e: FocusEvent) => void;
    onKeyDown: (e: KeyboardEvent) => void;
    onClick: (e: MouseEvent) => void;
  };
}

const typedIn = (at: EventTarget): string | null =>
  at instanceof HTMLTextAreaElement || (at instanceof HTMLInputElement && !['checkbox', 'radio', 'file', 'date'].includes(at.type)) ? at.id : null;

/** For words about something chosen, not typed: they never wait. */
export const NO_BOX = /(?!)/;

/** Spread `on` on the form or on the card of one line: the events of every box in it come up to it. */
export function useTypedBox(): TypedBox {
  const [box, setBox] = useState<string | null>(null);
  const save = useSavePress(() => setBox(null));
  return {
    box,
    on: {
      ...save.form,
      onInput: (e) => { const id = typedIn(e.target); if (id !== null) setBox(id); },
      // Words said as a press of Save leaves the box would move the button from under the finger: they come with the press itself.
      onBlur: () => save.leave(() => setBox(null)),
      onKeyDown: (e) => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) setBox(null); },
      // A phone may leave the cursor in the box when a button is pressed.
      onClick: (e) => { if (e.target instanceof Element && e.target.id !== box) setBox(null); },
    },
  };
}

/**
 * What to say of `problem` now; `about` fits the id of the box, or boxes, it is about. While one of them is typed in nothing new is
 * said; what was said before stays while it is still what is wrong, and goes when it is not. Take `aria-invalid` from it too, so the red edge comes with
 * the words, and put `data-needed` on the wrong box from `problem` itself, so the first press of Save finds it.
 */
export function useLateWords(typed: TypedBox, problem: string | null | undefined, about: RegExp): string | null {
  const [said, setSaid] = useState<string | null>(null);
  const waits = typed.box !== null && about.test(typed.box);
  const now = !problem || (waits && problem !== said) ? null : problem;
  if (now !== said) setSaid(now);
  return now;
}
