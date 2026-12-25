import { act, fireEvent } from '@testing-library/react';

// Presses the main button that stands in the bar now, whichever it is, as a finger that taps the same spot again does (issue #1506,
// app/ui/bar-guard.ts). A test that uses these turns the wait on with vi.unmock('<path>/app/ui/bar-wait').

export const barButton = (): HTMLElement => {
  const main = document.querySelector<HTMLElement>('.action-bar .rt-primary, .action-bar .btn-primary');
  if (!main) throw new Error('no main button in a bar');
  return main;
};

/** One whole tap: down, up, click. Nothing happens when no bar stands there, as with a real tap. */
export function tapBar(): void {
  const main = document.querySelector('.action-bar .rt-primary, .action-bar .btn-primary');
  if (!main) return;
  fireEvent.pointerDown(main);
  fireEvent.pointerUp(main);
  fireEvent.click(main);
}

let page = 0;
/** A page of its own, opened by a press outside any bar, as from the menu: how each test starts. */
export function openedFromElsewhere(): void {
  window.history.replaceState(null, '', `/bar-page-${++page}`);
  fireEvent.pointerDown(document.body);
  fireEvent.pointerUp(document.body);
  fireEvent.click(document.body);
}

export const later = (ms: number) => act(() => new Promise<void>((done) => { setTimeout(done, ms); }));
