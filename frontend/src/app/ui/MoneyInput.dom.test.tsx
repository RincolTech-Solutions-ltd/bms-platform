// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { MoneyAmountInput, MoneyInput, grouped, moneyDigits, nextCaret } from './MoneyInput';

// JUSTIFICATION-A3: review finding 3 asks for a key-by-key typing test; `press` reproduces a real keystroke's two
// steps (keydown, then the browser's own insertion unless it was prevented), which `fireEvent.change` alone skips.
/** A key as a browser handles it (as `scan.dom.test.tsx`'s own `press` does): keydown, then, unless our `onKeyDown`
 * prevented it, the character typed into the field over its selection with a real input event. */
function press(target: HTMLInputElement, key: string): boolean {
  const down = createEvent.keyDown(target, { key });
  fireEvent(target, down);
  if (down.defaultPrevented || key.length !== 1) return down.defaultPrevented;
  const start = target.selectionStart ?? target.value.length;
  const end = target.selectionEnd ?? start;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(target, target.value.slice(0, start) + key + target.value.slice(end));
  target.setSelectionRange(start + 1, start + 1);
  target.dispatchEvent(new Event('input', { bubbles: true }));
  return down.defaultPrevented;
}

// The one amount field (#520): UGX in whole shillings, the numeric keypad, separators as you type, minor units out.

afterEach(cleanup);

let last: number | null | undefined;

function Paid({ start = null }: { start?: number | null }) {
  const [paid, setPaid] = useState<number | null>(start);
  last = paid;
  return <MoneyInput label="Amount paid" valueMinor={paid} onChange={setPaid} error={paid === null ? 'Type the amount paid.' : null} />;
}

const input = () => screen.getByLabelText('Amount paid in UGX') as HTMLInputElement;

describe('MoneyInput', () => {
  it('opens the numeric keypad and shows UGX beside the figures', () => {
    render(<Paid start={250000} />);
    expect(input().getAttribute('inputmode')).toBe('numeric');
    expect(input().value).toBe('250,000');
    expect(input().closest('.money-input')?.textContent).toContain('UGX');
  });

  it('groups the thousands as the person types and hands back whole shillings', () => {
    render(<Paid />);
    fireEvent.change(input(), { target: { value: '1250' } });
    expect(input().value).toBe('1,250');
    expect(last).toBe(1250);
    fireEvent.change(input(), { target: { value: '1,2500' } });
    expect(input().value).toBe('12,500');
    expect(last).toBe(12500);
  });

  it('drops anything but digits and leading zeros, and never runs cents into the shillings', () => {
    render(<Paid />);
    fireEvent.change(input(), { target: { value: '00a55' } });
    expect(input().value).toBe('55');
    fireEvent.change(input(), { target: { value: '12,500.00' } });
    expect(input().value).toBe('12,500');
    expect(last).toBe(12500);
    fireEvent.change(input(), { target: { value: 'UGX 3.5' } });
    expect(last).toBe(3);
  });

  it('names the currency to a screen reader', () => {
    render(<Paid />);
    expect(input().id).toBeTruthy();
    expect(screen.getByText('in UGX', { exact: false }).className).toBe('visually-hidden');
  });

  it('hands back null when emptied, and shows the error once the field is left', () => {
    render(<Paid start={500} />);
    fireEvent.change(input(), { target: { value: '' } });
    expect(last).toBeNull();
    expect(input().getAttribute('aria-invalid')).toBe('false');
    fireEvent.blur(input());
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Type the amount paid.')).toBeTruthy();
  });

  it('groups through the one money formatter', () => {
    expect(grouped('')).toBe('');
    expect(grouped('5')).toBe('5');
    expect(grouped('1000000')).toBe('1,000,000');
  });
});

// JUSTIFICATION-A3: issue #1021 point 5 asks for unit tests of grouping, cursor and paste; MoneyAmountInput is new.
let lastBare: string | undefined;

function Bare({ start = '' }: { start?: string }) {
  const [v, setV] = useState(start);
  lastBare = v;
  return (
    <div>
      <label htmlFor="bare-amount">Amount</label>
      <MoneyAmountInput id="bare-amount" value={v} onChange={setV} />
    </div>
  );
}

const bare = () => screen.getByLabelText('Amount') as HTMLInputElement;

// The bare input dropped into a screen's own markup (the Sell screen's line price, Buy stock's cost and price, #1021):
// no label or UGX badge of its own, but the same grouping, paste and cursor rules as MoneyInput.
describe('MoneyAmountInput, the bare grouped input (#1021)', () => {
  it('groups live as it is typed: 3, 30, 300, 3,000, 30,000, and hands back the plain digits', () => {
    render(<Bare />);
    for (const [typed, shown] of [['3', '3'], ['30', '30'], ['300', '300'], ['3000', '3,000'], ['30000', '30,000']] as const) {
      fireEvent.change(bare(), { target: { value: typed } });
      expect(bare().value).toBe(shown);
      expect(lastBare).toBe(typed);
    }
  });

  it('accepts a paste of "30000", "30,000" or "UGX 30,000" alike, all down to the plain digits', () => {
    for (const pasted of ['30000', '30,000', 'UGX 30,000']) {
      render(<Bare />);
      fireEvent.change(bare(), { target: { value: pasted } });
      expect(bare().value).toBe('30,000');
      expect(lastBare).toBe('30000');
      cleanup();
    }
  });

  it('deletes down to empty, never forcing a 0 back in', () => {
    render(<Bare start="500" />);
    fireEvent.change(bare(), { target: { value: '' } });
    expect(bare().value).toBe('');
    expect(lastBare).toBe('');
  });

  it('is tabular wherever it is dropped in, with no currency badge of its own', () => {
    render(<Bare start="500" />);
    expect(bare().className).toContain('money-amount-input');
    expect(bare().closest('.money-input')).toBeNull();
  });

  // JUSTIFICATION-A3: review finding 3, a real correctness bug (typed cents ran into the whole number); covered by
  // key-by-key `press`, which `fireEvent.change` alone cannot reproduce.
  it('rejects a typed "." key by key, so cents are never run into the whole number (review finding 3)', () => {
    render(<Bare />);
    const field = bare();
    field.focus();
    for (const k of '12500') press(field, k);
    expect(field.value).toBe('12,500');
    expect(lastBare).toBe('12500');
    // The "." does nothing at all: not accepted, not silently dropped into the next change, the same as a letter.
    expect(press(field, '.')).toBe(true);
    expect(field.value).toBe('12,500');
    expect(lastBare).toBe('12500');
    // Typed on, the next digits are plainly more whole shillings, never the cents of 125.00 and never a 1,250,000 jump.
    for (const k of '00') press(field, k);
    expect(field.value).toBe('1,250,000');
    expect(lastBare).toBe('1250000');
  });

  it('rejects a typed letter or comma the same way, leaving Backspace and the arrows through', () => {
    render(<Bare start="40" />);
    const field = bare();
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    expect(press(field, 'a')).toBe(true);
    expect(press(field, ',')).toBe(true);
    expect(field.value).toBe('40');
    expect(press(field, 'Backspace')).toBe(false);
    expect(press(field, 'ArrowLeft')).toBe(false);
  });
});

// The cursor stays after the same digit once the separators move (#1021): nextCaret is the pure part of that, so the
// cases (typing at the end, inserting and deleting in the middle, cents dropped) are checked without a real caret.
describe('nextCaret, the cursor MoneyAmountInput keeps after a change (#1021)', () => {
  it('stays at the end when the person types there', () => {
    expect(nextCaret('3000', 4)).toBe(5); // shown as "3,000"; the caret sits past the last 0
  });

  it('stays after the same digit when one is inserted in the middle, even where a new comma appears', () => {
    // "30,000" (digits 30000) with the caret right after the comma; typing "9" there gives "30,9000" with the caret at 4.
    expect(nextCaret('30,9000', 4)).toBe(3); // shown as "309,000"; the caret sits right after the typed 9
  });

  it('stays after the same digit when one is deleted from the middle, never jumping to the end', () => {
    // "30,000" with the caret at 4; Backspace removes the digit before it, giving "30,00" with the caret at 3.
    expect(nextCaret('30,00', 3)).toBe(3); // shown as "3,000"; the caret sits after the 2nd digit, not at the end (5)
  });

  it('drops the cents point and whatever follows it before counting digits', () => {
    expect(nextCaret('1,250.5', 7)).toBe(5); // shown as "1,250"; the ".5" is never counted or kept
  });
});

describe('moneyDigits, what a paste or a keystroke means (#1021)', () => {
  it('strips everything but digits, a leading zero included, and stops at a point', () => {
    expect(moneyDigits('30000')).toBe('30000');
    expect(moneyDigits('30,000')).toBe('30000');
    expect(moneyDigits('UGX 30,000')).toBe('30000');
    expect(moneyDigits('00a55')).toBe('55');
    expect(moneyDigits('12,500.00')).toBe('12500');
    expect(moneyDigits('')).toBe('');
  });
});
