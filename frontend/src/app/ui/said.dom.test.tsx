// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useSaid } from './said';

// Issue #1783 (docs/ui-rules.md rule 10): what is wrong is said when the box is left, a button is pressed or the form is sent, never while
// the person is still typing.

const RIGHT = '0712345678';

function Phone() {
  const [value, setValue] = useState('');
  const said = useSaid(value && value !== RIGHT ? 'Type all ten digits.' : null);
  return (
    <form onSubmit={(e) => e.preventDefault()}>
      <input aria-label="Phone" value={value} aria-invalid={said !== null} onChange={(e) => setValue(e.target.value)} />
      <button type="button">Other</button>
      {said && <p role="alert">{said}</p>}
    </form>
  );
}

const box = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Phone' });
const said = () => screen.queryByRole('alert')?.textContent ?? null;
const type = (value: string) => { act(() => box().focus()); fireEvent.input(box(), { target: { value } }); };
/** The words come once the click is over, so the form has read it first; that a tick is kept is read in Chromium, layout/customer-payment. */
const press = () => act(async () => {
  fireEvent.click(screen.getByRole('button'));
  expect(said()).toBeNull();
  await new Promise((done) => { setTimeout(done); });
});

afterEach(cleanup);

describe('useSaid', () => {
  it('says nothing while the box is typed in, and keeps every letter', () => {
    render(<Phone />);
    for (const value of ['0', '07', '071']) {
      type(value);
      expect(box().value).toBe(value);
      expect(said()).toBeNull();
      expect(box().getAttribute('aria-invalid')).toBe('false');
    }
  });

  it.each<[string, () => unknown]>([
    ['the box is left', () => act(() => box().blur())],
    ['a button is pressed, the cursor still in the box', press],
    ['the form is sent', () => fireEvent.submit(box())],
  ])('says it once %s', async (_, leave) => {
    render(<Phone />);
    type('071');
    await leave();
    expect(said()).toBe('Type all ten digits.');
    expect(box().getAttribute('aria-invalid')).toBe('true');
  });

  it('keeps what it said while the box is typed in again, and drops it as soon as the value is right', () => {
    render(<Phone />);
    type('071');
    act(() => box().blur());
    type('0712');
    expect(said()).toBe('Type all ten digits.');
    type(RIGHT);
    expect(said()).toBeNull();
    // Wrong again while typing: said at the next leave.
    type('071234567');
    expect(said()).toBeNull();
    act(() => box().blur());
    expect(said()).toBe('Type all ten digits.');
  });

  it('waits for the click when a press leaves the box, so no button moves from under the finger', async () => {
    render(<Phone />);
    type('071');
    fireEvent.pointerDown(screen.getByRole('button'));
    act(() => box().blur());
    expect(said()).toBeNull();
    await press();
    expect(said()).toBe('Type all ten digits.');
  });
});
