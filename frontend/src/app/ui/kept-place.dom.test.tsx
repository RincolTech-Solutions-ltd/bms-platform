// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useFromTheTop } from './kept-place';

// Issue #1783 (docs/ui-rules.md rule 67): what takes the place of a form is read from its top. That Made so far stays where the person tapped
// is read in Chromium, layout/phone-faults.layout.test.ts.

function Form({ shown }: { shown: unknown }) {
  useFromTheTop(shown);
  return null;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('goes to the top when what was saved shows and when the next form does, and at no other time', () => {
  const scrollTo = vi.fn();
  vi.stubGlobal('scrollTo', scrollTo);
  const { rerender } = render(<Form shown={null} />);
  rerender(<Form shown={undefined} />);
  expect(scrollTo).not.toHaveBeenCalled();
  rerender(<Form shown={{ id: 's1' }} />);
  expect(scrollTo.mock.calls).toEqual([[0, 0]]);
  // The same sale read again from the server.
  rerender(<Form shown={{ id: 's1', receipt_no: 'R1' }} />);
  expect(scrollTo).toHaveBeenCalledTimes(1);
  rerender(<Form shown={null} />);
  expect(scrollTo).toHaveBeenCalledTimes(2);
});

it('goes to the top of its own card where the form is far down a page (issue #1795)', () => {
  const [scrollTo, intoView] = [vi.fn(), vi.fn()];
  vi.stubGlobal('scrollTo', scrollTo);
  function InCard({ shown }: { shown: unknown }) {
    const card = useRef<HTMLElement>(null);
    useFromTheTop(shown, card);
    return <section ref={(e) => { if (e) e.scrollIntoView = intoView; (card as { current: HTMLElement | null }).current = e; }} />;
  }
  const { rerender } = render(<InCard shown={null} />);
  expect(intoView).not.toHaveBeenCalled();
  rerender(<InCard shown={{ receipt_no: 'R1' }} />);
  expect(intoView.mock.calls).toEqual([[{ block: 'start' }]]);
  expect(scrollTo).not.toHaveBeenCalled();
});

it('goes to the top at each named step', () => {
  const scrollTo = vi.fn();
  vi.stubGlobal('scrollTo', scrollTo);
  const { rerender } = render(<Form shown="count" />);
  rerender(<Form shown="check" />);
  rerender(<Form shown="check" />);
  rerender(<Form shown="done" />);
  expect(scrollTo).toHaveBeenCalledTimes(2);
});
