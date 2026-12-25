// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { barButton, later, openedFromElsewhere, tapBar } from '../../test-utils/bar-press';
import { ActionBar, ActionWords } from './ActionBar';

vi.unmock('./bar-wait');

// Two quick presses on the bar never do two things (issue #1506, ADR-229 point 8): a main button that has just taken the place of
// another takes no press for 600 ms, by finger, mouse, Enter or Space. An amount or a count on the button does not start it.

const save = vi.fn();
let page = 0;

beforeEach(() => {
  save.mockReset();
  openedFromElsewhere();
});
afterEach(cleanup);

/** Review, then a new Save button in its place. */
function TwoSteps() {
  const [review, setReview] = useState(false);
  return review
    ? <section><ActionBar><button type="button" onClick={() => setReview(false)}>Change</button><button type="button" className="rt-primary" onClick={save}>Save</button></ActionBar></section>
    : <form><ActionBar><button type="button" className="rt-primary" onClick={() => setReview(true)}>Review</button></ActionBar></form>;
}
const Bar = ({ children, step }: { children: ReactNode; step?: string }) => <ActionBar step={step}><button type="button" className="rt-primary" onClick={save}>{children}</button></ActionBar>;

describe('a main button that has just taken the place of another', () => {
  it.each([0, 150, 500])('takes no second tap %i ms after the first, and takes one after the wait', async (ms) => {
    render(<TwoSteps />);
    tapBar();
    if (ms > 0) await later(ms);
    tapBar();
    expect(save).not.toHaveBeenCalled();
    await later(650);
    tapBar();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('counts a press from when it began, so a finger that came down too early does nothing', async () => {
    render(<TwoSteps />);
    tapBar();
    fireEvent.pointerDown(barButton());
    await later(650);
    fireEvent.pointerUp(barButton());
    fireEvent.click(barButton());
    expect(save).not.toHaveBeenCalled();
  });

  it.each(['Enter', ' '])('takes nothing from the key "%s" held down, and takes a new press of it', async (key) => {
    render(<TwoSteps />);
    fireEvent.keyDown(barButton(), { key });
    fireEvent.click(barButton());
    for (let i = 0; i < 7; i++) {
      await later(100);
      fireEvent.keyDown(barButton(), { key, repeat: true });
      fireEvent.click(barButton());
    }
    expect(save).not.toHaveBeenCalled();
    fireEvent.keyUp(barButton(), { key });
    await later(10);
    fireEvent.keyDown(barButton(), { key });
    fireEvent.click(barButton());
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('holds back a quick Enter in a field of the form that just opened, which presses its button', async () => {
    const sent = vi.fn();
    function Page() {
      const [open, setOpen] = useState(false);
      return open
        ? <form onSubmit={(e) => { e.preventDefault(); sent(); }}><input aria-label="Amount" /><ActionBar><button type="submit" className="rt-primary">Save</button></ActionBar></form>
        : <ActionBar><button type="button" className="rt-primary" onClick={() => setOpen(true)}>Add</button></ActionBar>;
    }
    render(<Page />);
    tapBar();
    // The browser turns Enter in a field into a click on the form's button, with no point on the screen.
    fireEvent.keyDown(screen.getByLabelText('Amount'), { key: 'Enter' });
    fireEvent.click(barButton());
    expect(sent).not.toHaveBeenCalled();
    fireEvent.keyUp(screen.getByLabelText('Amount'), { key: 'Enter' });
    await later(650);
    fireEvent.click(barButton());
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('waits too when only the words, or only the step behind the same button, change', async () => {
    const { rerender } = render(<Bar step="one">Next</Bar>);
    tapBar();
    expect(save).toHaveBeenCalledTimes(1);
    rerender(<Bar step="one">Finish</Bar>);
    tapBar();
    expect(save).toHaveBeenCalledTimes(1);
    await later(650);
    tapBar();
    expect(save).toHaveBeenCalledTimes(2);
    rerender(<Bar step="two">Finish</Bar>);
    tapBar();
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('waits when the page changed it by itself just before the finger came', () => {
    const { rerender } = render(<Bar key="a">Send</Bar>);
    rerender(<Bar key="b">Receive</Bar>);
    tapBar();
    expect(save).not.toHaveBeenCalled();
  });

  it('looks and reads the same through the wait', () => {
    render(<TwoSteps />);
    tapBar();
    const held = barButton();
    expect([held.hasAttribute('disabled'), held.getAttribute('aria-disabled'), held.getAttribute('aria-busy'), held.className]).toEqual([false, null, null, 'rt-primary']);
  });

  it('lets nothing else in the bar be pressed by the same tap, and holds back no button outside it', () => {
    const outside = vi.fn();
    render(<><button type="button" onClick={outside}>Outside</button><TwoSteps /></>);
    tapBar();
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(barButton().textContent).toBe('Save');
    fireEvent.click(screen.getByRole('button', { name: 'Outside' }));
    expect(outside).toHaveBeenCalledTimes(1);
  });
});

describe('what does not start the wait', () => {
  it('an amount or a count that changes on the button', () => {
    const { rerender } = render(<Bar><ActionWords>Record sale</ActionWords></Bar>);
    for (const [i, amount] of ['UGX 1,500', 'UGX 23,000', undefined].entries()) {
      rerender(<Bar><ActionWords amount={amount}>Record sale</ActionWords></Bar>);
      tapBar();
      expect(save).toHaveBeenCalledTimes(i + 1);
    }
    rerender(<Bar>Update 1 price</Bar>);
    save.mockReset();
    // Other words than before: held once, then the count alone changes.
    tapBar();
    expect(save).not.toHaveBeenCalled();
  });

  it('one more or one less of what is counted in its words', async () => {
    const { rerender } = render(<Bar>Update 1 price</Bar>);
    rerender(<Bar>Update 12 prices</Bar>);
    tapBar();
    rerender(<Bar>Apply the ticked ones</Bar>);
    await later(650);
    rerender(<Bar>Apply the ticked ones (3)</Bar>);
    tapBar();
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('the first button of a page opened from the menu or a list', () => {
    render(<Bar>Record sale</Bar>);
    tapBar();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('a page opened from elsewhere right after another page with a bar', () => {
    const first = render(<Bar>Add expense</Bar>);
    window.history.replaceState(null, '', `/bar-${++page}`);
    first.unmount();
    render(<Bar>Record sale</Bar>);
    tapBar();
    expect(save).toHaveBeenCalledTimes(1);
  });
});

it('waits on the next page when the bar opened it, however long it took to load', async () => {
  const first = render(<Bar>Save draft order</Bar>);
  tapBar();
  window.history.replaceState(null, '', `/bar-${++page}`);
  first.unmount();
  await later(300);
  render(<Bar>Send to the supplier</Bar>);
  tapBar();
  expect(save).toHaveBeenCalledTimes(1);
  await later(650);
  tapBar();
  expect(save).toHaveBeenCalledTimes(2);
});

it('waits when the last tap was where the bar now stands', () => {
  const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 390, top: 700, bottom: 780, width: 390, height: 80, x: 0, y: 700 } as DOMRect);
  fireEvent.click(document.body, { detail: 1, clientX: 200, clientY: 740 });
  render(<Bar>Disburse</Bar>);
  tapBar();
  expect(save).not.toHaveBeenCalled();
  box.mockRestore();
});
