// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useLateWords, useTypedBox } from './late-words';

// Issue #1783 (docs/ui-rules.md rule 10): words wait only while the person is typing in the very box they are about. Everything else is
// said at once.

const RIGHT = '0712345678';
const WORDS = 'Type all ten digits.';

function Phone() {
  const [value, setValue] = useState('');
  const [name, setName] = useState('');
  const typed = useTypedBox();
  const said = useLateWords(typed, value === '' || value === RIGHT ? null : value.length > 10 ? 'Too long.' : WORDS, /^phone$/);
  return (
    <form {...typed.on} onSubmit={(e) => e.preventDefault()}>
      <input id="phone" aria-label="Phone" value={value} aria-invalid={said !== null} onChange={(e) => setValue(e.target.value)} />
      <input id="name" aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
      <button type="button" onClick={() => setValue((v) => `${v}9`)}>One more</button>
      <button type="submit">Save</button>
      {said && <p role="alert">{said}</p>}
    </form>
  );
}

const box = (name = 'Phone') => screen.getByRole<HTMLInputElement>('textbox', { name });
const button = (name: string) => screen.getByRole('button', { name });
const said = () => screen.queryByRole('alert')?.textContent ?? null;
const type = (value: string, name?: string) => { act(() => box(name).focus()); fireEvent.input(box(name), { target: { value } }); };

afterEach(cleanup);

describe('useLateWords', () => {
  it('says nothing while the box is typed in, and keeps every letter', () => {
    render(<Phone />);
    for (const value of ['0', '07', '071']) {
      type(value);
      expect(box().value).toBe(value);
      expect(said()).toBeNull();
      expect(box().getAttribute('aria-invalid')).toBe('false');
    }
  });

  it.each<[string, () => void]>([
    ['the box is left', () => act(() => box().blur())],
    ['Enter is pressed in it', () => void fireEvent.keyDown(box(), { key: 'Enter' })],
    ['the send button is pressed, the cursor still in the box', () => void fireEvent.click(button('Save'))],
    ['a button changes it, the cursor still in the box', () => void fireEvent.click(button('One more'))],
  ])('says it once %s', (_, act_) => {
    render(<Phone />);
    type('071');
    act_();
    expect(said()).toBe(WORDS);
    expect(box().getAttribute('aria-invalid')).toBe('true');
  });

  it('says it at once while another box is typed in, or none', () => {
    render(<Phone />);
    fireEvent.click(button('One more'));
    expect(said()).toBe(WORDS);
    cleanup();
    render(<Phone />);
    type('Test', 'Name');
    fireEvent.change(box(), { target: { value: '071' } });
    expect(said()).toBe(WORDS);
  });

  it('keeps what it said while that is still what is wrong, and drops it once it is not', () => {
    render(<Phone />);
    type('071');
    act(() => box().blur());
    type('0712');
    expect(said()).toBe(WORDS);
    // Another thing is wrong now: the old words go, the new ones wait.
    type(`${RIGHT}9`);
    expect(said()).toBeNull();
    act(() => box().blur());
    expect(said()).toBe('Too long.');
    type(RIGHT);
    expect(said()).toBeNull();
  });

  it('says it with the press of Save, not as the press begins, so the button never moves from under the finger', () => {
    render(<Phone />);
    type('071');
    fireEvent.pointerDown(button('Save'));
    act(() => box().blur());
    expect(said()).toBeNull();
    fireEvent.click(button('Save'));
    expect(said()).toBe(WORDS);
  });

  it('waits for the end of a press outside the form too, and is said after the click, never during it (issue #1795)', async () => {
    render(<><Phone /><a href="#next">Next</a></>);
    type('071');
    const next = screen.getByRole('link', { name: 'Next' });
    fireEvent.pointerDown(next);
    act(() => box().blur());
    expect(said()).toBeNull();
    fireEvent.click(next);
    // Drawn in the middle of a click, a tick would be put back and the tap lost (customer-payment.layout.test.ts).
    expect(said()).toBeNull();
    await waitFor(() => expect(said()).toBe(WORDS));
  });

  it.each([
    ['a press with no click after it', () => <p>Test words</p>, 0],
    ['a button switched off by its group', () => <fieldset disabled><button type="button">Test words</button></fieldset>, 0],
  ])('is not held by %s (issue #1795)', async (_, Other, button) => {
    render(<><Phone /><Other /></>);
    type('071');
    const on = screen.getByText('Test words');
    fireEvent.pointerDown(on, { button });
    act(() => box().blur());
    expect(said()).toBeNull();
    fireEvent.pointerUp(on, { button });
    await waitFor(() => expect(said()).toBe(WORDS));
  });

  it('is not held by a press of another button than the main one (issue #1795)', () => {
    render(<><Phone /><p>Test words</p></>);
    type('071');
    const down = new MouseEvent('pointerdown', { bubbles: true, button: 2 });
    act(() => { screen.getByText('Test words').dispatchEvent(down); });
    act(() => box().blur());
    expect(said()).toBe(WORDS);
  });

  it('is not held by a press that never ended', () => {
    render(<Phone />);
    type('071');
    fireEvent.pointerDown(button('Save'));
    fireEvent.keyDown(box(), { key: 'Tab' });
    act(() => box().blur());
    expect(said()).toBe(WORDS);
  });
});
