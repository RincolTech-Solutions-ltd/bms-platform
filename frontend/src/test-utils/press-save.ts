import { act, fireEvent } from '@testing-library/react';
import { expect, vi } from 'vitest';

/** A phone's width, for useIsPhone. Undo it with vi.unstubAllGlobals(). */
export const onAPhone = () => vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));

/**
 * One press of Save as a browser sends it, with the cursor still in a box: the pointer goes down, the box is left, the button is
 * pressed. Nothing may be said between the two, or the button moves from under the finger and the press is lost.
 */
export function pressSave(save: HTMLElement, from?: HTMLElement | null) {
  act(() => from?.focus());
  const before = document.querySelectorAll('[role="alert"]').length;
  fireEvent.pointerDown(save);
  act(() => save.focus());
  expect(document.querySelectorAll('[role="alert"]').length, 'words drawn before the press ended').toBe(before);
  fireEvent.click(save);
}
