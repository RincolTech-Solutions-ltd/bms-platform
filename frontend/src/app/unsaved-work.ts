import { useEffect, useId, useRef } from 'react';

// What a reload would cost the person right now (#576): a cart on Sell or a form with typed changes. The app updates itself only
// when nothing is registered here, so it never reloads in the middle of a sale or a half-typed form. A screen sets its entry while
// it holds work and clears it when the work is saved, discarded or the screen closes.

const holders = new Set<string>();
const listeners = new Set<(ended: string | null) => void>();

// Which piece of work a field belongs to (issue #1651). page-work.ts says which field is in the person's hand; the piece whose own
// values change with it takes it, and the form it stands in, so that the end of one piece never lets go of another's.
let inHand: Element | null = null;
const belongs = new WeakMap<Element, string>();

/** The form of a field or a button, also when it stands elsewhere on the page and only names its form. */
export const formOf = (el: Element): Element | null => (el as Partial<HTMLInputElement>).form ?? el.closest('form');

/** The field being changed at this moment, or null. */
export function setInHand(el: Element | null): void {
  inHand = el;
}

function claim(id: string): void {
  if (!inHand) return;
  belongs.set(inHand, id);
  const form = formOf(inHand);
  const of = form && belongs.get(form);
  if (form && (!of || !holders.has(of))) belongs.set(form, id);
}

/** The registered piece of work this field belongs to; undefined for a field of a form that registers nothing. */
export function workOf(el: Element): string | undefined {
  const form = formOf(el);
  return belongs.get(el) ?? (form ? belongs.get(form) : undefined);
}

/** Records that `id` holds unsaved work (`dirty`) or no longer does. */
export function setUnsavedWork(id: string, dirty: boolean): void {
  if (dirty === holders.has(id)) return;
  if (dirty) holders.add(id);
  else holders.delete(id);
  listeners.forEach((listener) => listener(dirty ? null : id));
}

/** Whether any screen holds unsaved work. */
export const hasUnsavedWork = (): boolean => holders.size > 0;

/** Calls `listener` whenever a piece of work begins (null) or ends (its id), once each; returns the unsubscribe. */
export function onUnsavedWorkChange(listener: (ended: string | null) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Registers the calling screen's unsaved work while `dirty` is true, and clears it when the screen closes. `typed` is what its fields
 * hold, as text or as state that changes only with them: a form whose fields stay on the page after it was saved or cancelled gives it,
 * so they are let go with it. Without it the piece has no fields of its own (a link shown once), and its end touches nobody else's.
 */
export function useUnsavedWork(dirty: boolean, typed?: unknown): void {
  const id = useId();
  const was = useRef(typed);
  // Before the next effect, which may end this piece with the very change that belongs to it.
  useEffect(() => {
    if (was.current === typed) return;
    was.current = typed;
    claim(id);
  }, [id, typed]);
  useEffect(() => {
    setUnsavedWork(id, dirty);
  }, [id, dirty]);
  useEffect(() => () => setUnsavedWork(id, false), [id]);
}
