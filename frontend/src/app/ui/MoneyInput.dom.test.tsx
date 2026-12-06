// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { CountInput, MoneyAmountInput, MoneyInput, countChangeHandler, grouped, groupDigitRuns, groupedCount, moneyDigits, nextCaret, nextCaretKept } from './MoneyInput';

// JUSTIFICATION-A3: review round 2, finding 2: a keydown-based test cannot prove the fix, since an Android soft
// keyboard never gives a real `key`; `type` fires the real `beforeinput` the component now reads, `data` and
// `inputType` and all, then, unless it was prevented, the browser's own insertion or deletion with a real input
// event (as `scan.dom.test.tsx`'s own `press` does for a keydown).
/** A `beforeinput` as the DOM gives it, whatever the keyboard: a physical key or a phone's own, composed or not,
 * since `data` and `inputType` are what the component filters on, never a keydown's `key`. */
function type(target: HTMLInputElement, data: string | null, inputType = 'insertText'): boolean {
  const ev = new InputEvent('beforeinput', { data, bubbles: true, cancelable: true, inputType });
  target.dispatchEvent(ev);
  if (ev.defaultPrevented) return true;
  const start = target.selectionStart ?? target.value.length;
  const end = target.selectionEnd ?? start;
  const backspace = inputType === 'deleteContentBackward' && start === end;
  const from = backspace ? Math.max(0, start - 1) : start;
  const insert = data ?? '';
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(target, target.value.slice(0, from) + insert + target.value.slice(end));
  const at = from + insert.length;
  target.setSelectionRange(at, at);
  target.dispatchEvent(new Event('input', { bubbles: true }));
  return false;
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

  // JUSTIFICATION-A3: review round 2, finding 1: the first fix only rejected the "." itself; the digits typed right
  // after it still ran on as more whole shillings one keystroke later (12500.00 key by key still gave 1,250,000).
  // Fixed by swallowing every digit typed after an attempted point too, cents dropped, until a real edit clears it.
  it('rejects a typed ".", and swallows the digits typed after it, so cents are never run into the whole number', () => {
    render(<Bare />);
    const field = bare();
    field.focus();
    for (const k of '12500') type(field, k);
    expect(field.value).toBe('12,500');
    expect(lastBare).toBe('12500');
    // The "." does nothing at all: not accepted, not silently dropped into the next change, the same as a letter.
    expect(type(field, '.')).toBe(true);
    expect(field.value).toBe('12,500');
    // Typed on, these are the cents the point tried to start, not two more whole shillings: dropped, never a
    // 1,250,000 jump.
    expect(type(field, '0')).toBe(true);
    expect(type(field, '0')).toBe(true);
    expect(field.value).toBe('12,500');
    expect(lastBare).toBe('12500');
    // A real edit (Backspace) clears the block, so typing resumes normally straight after it.
    expect(type(field, null, 'deleteContentBackward')).toBe(false);
    expect(field.value).toBe('1,250');
    expect(type(field, '9')).toBe(false);
    expect(field.value).toBe('12,509');
    expect(lastBare).toBe('12509');
  });

  // JUSTIFICATION-A3: review round 2, finding 2: on Android (Chrome with Gboard and others) every keydown reports
  // `key: "Unidentified"`, so a keydown-based filter never sees the "." at all; this fires only the `beforeinput`
  // such a keyboard gives, with no keydown, to prove the component reads that and not a keydown's own key.
  it('rejects a "." an Android keyboard composes too, where a keydown-based filter would miss it', () => {
    render(<Bare start="500" />);
    const field = bare();
    field.focus();
    expect(type(field, '.', 'insertText')).toBe(true);
    expect(field.value).toBe('500');
    expect(type(field, '0')).toBe(true);
    expect(field.value).toBe('500');
  });

  // JUSTIFICATION-A3: review round 3, finding 2: a composing keyboard can send a beforeinput that is not
  // cancelable, so the "." sometimes lands despite the native listener's preventDefault; `fireEvent.change` here
  // sets the value directly, the same as such a composition would, bypassing beforeinput entirely.
  it('re-arms the block from a committed "." even where beforeinput could not stop it', () => {
    render(<Bare />);
    const field = bare();
    field.focus();
    for (const k of '125') type(field, k);
    expect(field.value).toBe('125');
    fireEvent.change(field, { target: { value: '125.' } });
    expect(field.value).toBe('125');
    expect(lastBare).toBe('125');
    // Blocked from the committed dot, the same as if beforeinput had caught it: digits typed next are swallowed.
    expect(type(field, '0')).toBe(true);
    expect(type(field, '0')).toBe(true);
    expect(field.value).toBe('125');
    expect(lastBare).toBe('125');
  });

  // JUSTIFICATION-A3: review round 3, finding 3: the block used to outlive the field entirely (never cleared by
  // blur, focus or a moved caret), so stepping away to another field and back left the very next keystroke
  // swallowed with nothing on screen to explain why.
  it('clears the block on blur, so a later keystroke is never swallowed with no visible cause', () => {
    render(<Bare />);
    const field = bare();
    field.focus();
    for (const k of '125') type(field, k);
    expect(type(field, '.')).toBe(true);
    expect(type(field, '0')).toBe(true);
    fireEvent.blur(field);
    field.focus();
    expect(type(field, '0')).toBe(false);
    expect(field.value).toBe('1,250');
    expect(lastBare).toBe('1250');
  });

  // JUSTIFICATION-A3: review round 4, finding M1: a paste with a point of its own (kept, not dropped, by moneyDigits)
  // was wrongly treated the same as a typed or composed "." and armed the block, so a digit typed right after a
  // paste was silently swallowed with nothing on screen to say why; the paste test never typed after pasting, so it
  // missed this.
  it('never blocks the digit typed right after a paste, even where the pasted text has a point of its own', () => {
    render(<Bare />);
    const field = bare();
    field.focus();
    expect(type(field, '12,500.00', 'insertFromPaste')).toBe(false);
    expect(field.value).toBe('12,500');
    expect(type(field, '0')).toBe(false);
    expect(field.value).toBe('125,000');
    expect(lastBare).toBe('125000');
  });

  // JUSTIFICATION-A3: review round 5, finding 1: Gboard's clipboard chip, autofill and voice input commit a whole
  // amount as a plain insertText of more than one character, not insertFromPaste; rejecting every non-digit single
  // character used to reject these whole too, breaking the issue's own paste requirement on the keyboard it names.
  it('lets a multi-character insertText through untouched too, the same as a paste, and never blocks after it', () => {
    render(<Bare />);
    const field = bare();
    field.focus();
    expect(type(field, '30,000', 'insertText')).toBe(false);
    expect(field.value).toBe('30,000');
    expect(lastBare).toBe('30000');
    expect(type(field, '0')).toBe(false);
    expect(field.value).toBe('300,000');
    expect(lastBare).toBe('300000');
  });

  // JUSTIFICATION-A3: review round 6, finding 5: a composing keyboard can deliver more than one character at a
  // time too ("125." in one insertCompositionText), which is not a bulk insert the way a clipboard chip or
  // autofill is; letting it bypass the filter the same way would let a composed "." and the digits after it
  // through unblocked, the exact bug finding 1 (round 2) fixed for a single typed ".".
  it('rejects a multi-character composed "." too, where a bulk-insert bypass would otherwise let it through', () => {
    render(<Bare />);
    const field = bare();
    field.focus();
    expect(type(field, '125.', 'insertCompositionText')).toBe(true);
    expect(field.value).toBe('');
    expect(type(field, '0')).toBe(true);
    expect(field.value).toBe('');
  });

  // JUSTIFICATION-A3: review round 4, finding M2: only blur and a dot-free change used to clear the block, so moving
  // the caret by hand (a tap to reposition it, or an arrow key) while still blocked left the next keystroke
  // swallowed with nothing on screen to say why.
  it('clears the block when the caret is moved by hand, by a tap or an arrow key, not only by blur', () => {
    render(<Bare />);
    const field = bare();
    field.focus();
    for (const k of '125') type(field, k);
    expect(type(field, '.')).toBe(true);
    fireEvent.pointerDown(field);
    expect(type(field, '0')).toBe(false);
    expect(field.value).toBe('1,250');

    cleanup();
    render(<Bare />);
    const field2 = bare();
    field2.focus();
    for (const k of '125') type(field2, k);
    expect(type(field2, '.')).toBe(true);
    fireEvent.keyDown(field2, { key: 'ArrowLeft' });
    expect(type(field2, '0')).toBe(false);
    expect(field2.value).toBe('1,250');

    // Review round 4's nice-to-have: a select-all moves the caret to both ends of the field at once.
    cleanup();
    render(<Bare />);
    const field3 = bare();
    field3.focus();
    for (const k of '125') type(field3, k);
    expect(type(field3, '.')).toBe(true);
    fireEvent.keyDown(field3, { key: 'a', ctrlKey: true });
    expect(type(field3, '0')).toBe(false);
    expect(field3.value).toBe('1,250');
  });

  it('rejects a typed letter or comma the same way, without blocking the digit typed right after it', () => {
    render(<Bare start="40" />);
    const field = bare();
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    expect(type(field, 'a')).toBe(true);
    expect(type(field, ',')).toBe(true);
    expect(field.value).toBe('40');
    expect(type(field, '5')).toBe(false);
    expect(field.value).toBe('405');
  });

  it('lets a paste or a drop through untouched, for moneyDigits to normalise, point and all', () => {
    render(<Bare />);
    const field = bare();
    field.focus();
    expect(type(field, '12,500.00', 'insertFromPaste')).toBe(false);
    expect(field.value).toBe('12,500');
    expect(lastBare).toBe('12500');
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

// JUSTIFICATION-A3: the review verdict on head 793a6e2 (must-fix 1 and 2) pins the four new pure functions
// MoneyInput.tsx now exports for them; no existing describe block covers any of the four.
describe('groupDigitRuns and nextCaretKept, grouping a value with its own sign or point (must-fix 1)', () => {
  it('groups a negative amount, the sign kept', () => {
    expect(groupDigitRuns('-5000')).toBe('-5,000');
  });
  it('groups the whole part of a decimal, the point and cents kept', () => {
    expect(groupDigitRuns('20000.50')).toBe('20,000.50');
  });
  // Review verdict on head a8d990a, should-fix 2: a digit run grouped on both sides of the point turned
  // "20000.5000" into "20,000.5,000"; everything from the point onward is never grouped, the same as groupedCount.
  it('never groups a run after the point, however many digits it holds', () => {
    expect(groupDigitRuns('20000.5000')).toBe('20,000.5000');
    expect(groupDigitRuns('1.2345')).toBe('1.2345');
  });
  it('groups a very long digit run', () => {
    expect(groupDigitRuns('99999999999999999999')).toBe('99,999,999,999,999,999,999');
  });
  it('leaves a letter in place and groups the digits around it', () => {
    expect(groupDigitRuns('twenty')).toBe('twenty');
    expect(groupDigitRuns('1500000a')).toBe('1,500,000a');
  });
  it('stays after the same digit typed just past a comma', () => {
    // "-3,000" with the caret right after the comma; typing "0" there gives "-3,0000" with the caret at 4,
    // shown as "-30,000"; the caret sits right after the typed 0, at 3, not swept past the comma that follows it.
    expect(nextCaretKept('-3,0000', 4, '-30,000')).toBe(3);
  });
});

describe('groupedCount and countChangeHandler, a typed count or quantity (issue #1021 point 2, must-fix 2)', () => {
  it('groups a whole-number count of 1,000 or more, and leaves a smaller one alone', () => {
    expect(groupedCount('1500')).toBe('1,500');
    expect(groupedCount('256')).toBe('256');
  });
  it('shows a part pack exactly as typed, never grouped', () => {
    expect(groupedCount('1500.5')).toBe('1500.5');
    expect(groupedCount('12.250')).toBe('12.250');
  });
  it('stores the plain digits, a comma never reaching the stored value', () => {
    function Harness() {
      const [stored, setStored] = useState('');
      return <input aria-label="count" value={groupedCount(stored)} onChange={countChangeHandler(stored, setStored)} />;
    }
    render(<Harness />);
    const input = screen.getByLabelText('count') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '1500' } });
    expect(input.value).toBe('1,500');
  });
  it('stops grouping the moment a decimal point is typed, a part pack shown exactly as typed', () => {
    function Harness() {
      const [stored, setStored] = useState('');
      return <input aria-label="count" value={groupedCount(stored)} onChange={countChangeHandler(stored, setStored)} />;
    }
    render(<Harness />);
    const input = screen.getByLabelText('count') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '1500.5' } });
    expect(input.value).toBe('1500.5');
  });
  // JUSTIFICATION-A3: review verdict on head 51596da, must-fix 1, pins a real data-loss bug (a typed decimal comma
  // silently read as a thousands separator); no existing test exercises a comma the person typed rather than one
  // the display itself inserted.
  // A soft keypad whose own decimal key types "," (some locales' do) must never be silently taken for a thousands
  // separator and stripped into a different, 10x count.
  it('never silently strips a typed decimal comma into a 10x count', () => {
    function Harness() {
      const [stored, setStored] = useState('');
      return <input aria-label="count" value={groupedCount(stored)} onChange={countChangeHandler(stored, setStored)} />;
    }
    render(<Harness />);
    const input = screen.getByLabelText('count') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '2,5' } });
    expect(input.value).toBe('2,5');
    fireEvent.change(input, { target: { value: '1,5' } });
    expect(input.value).toBe('1,5');
  });
  it('still strips a comma typed past an already-grouped display, read as a count of 15,000', () => {
    function Harness() {
      const [stored, setStored] = useState('');
      return <input aria-label="count" value={groupedCount(stored)} onChange={countChangeHandler(stored, setStored)} />;
    }
    render(<Harness />);
    const input = screen.getByLabelText('count') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '1,5000' } });
    expect(input.value).toBe('15,000');
  });
  // JUSTIFICATION-A3: review verdict on head fadcf20, must-fix 1: the two cases above never typed a comma then kept
  // typing past it, the one shape looksGrouped alone cannot always tell from a real thousands separator (a decimal
  // comma whose fraction reaches exactly 3 digits). Once a comma is ever committed, every later edit must read the
  // raw text whole, since a stored comma can only ever be one the person typed.
  it('stays invalid through every stage of typing a decimal comma number key by key', () => {
    function Harness() {
      const [stored, setStored] = useState('');
      return <input aria-label="count" value={groupedCount(stored)} onChange={countChangeHandler(stored, setStored)} />;
    }
    render(<Harness />);
    const input = screen.getByLabelText('count') as HTMLInputElement;
    for (const value of ['1', '1,', '1,2', '1,25', '1,250']) {
      fireEvent.change(input, { target: { value } });
      expect(input.value).toBe(value);
    }
  });
  // Review verdict on head fadcf20, should-fix 6: a stored comma that is not ours (looksGrouped false for it) must
  // never be regrouped around, which mixed our own separators into the person's own ("12345,6" to "12,345,6").
  it('shows a stored comma exactly as stored, never mixed with our own grouping', () => {
    expect(groupedCount('12345,6')).toBe('12345,6');
  });
  // JUSTIFICATION-A3: review verdict on head b83a72b, must-fix 1: a plain "does `previous` have any comma" latch
  // could itself be set by a comma our own display drew, left briefly alone in storage by a near-miss edit
  // (a "," typed right after an already-grouped display, then backspaced away); it then never let go, so typing on
  // never grouped again. No existing test ever recovers from a comma once committed.
  it('recovers once a comma that was only ever ours is backspaced away, and keeps grouping after', () => {
    function Harness() {
      const [stored, setStored] = useState('1500');
      return <input aria-label="count" value={groupedCount(stored)} onChange={countChangeHandler(stored, setStored)} />;
    }
    render(<Harness />);
    const input = screen.getByLabelText('count') as HTMLInputElement;
    expect(input.value).toBe('1,500');
    fireEvent.change(input, { target: { value: '1,500,' } }); // a "," typed right after the drawn one
    expect(input.value).toBe('1,500,');
    fireEvent.change(input, { target: { value: '1,500' } }); // Backspace removes the typed one
    expect(input.value).toBe('1,500'); // the drawn comma alone, briefly indistinguishable from a valid display
    fireEvent.change(input, { target: { value: '1,5000' } }); // typing on regroups correctly, not "1,5,000"
    expect(input.value).toBe('15,000');
  });
});

// JUSTIFICATION-A3: review verdict on head defec3d, must-fix 1: a typed decimal comma whose own fraction happens to
// land on exactly 3 digits is indistinguishable, by any after-the-fact check of the stored text, from one of our
// own thousands separators; CountInput removes the ambiguity at the keystroke itself instead, the same beforeinput
// architecture MoneyAmountInput already uses for ".". No existing test exercises a real beforeinput on a count
// field at all, only fireEvent.change with a value already decided.
describe('CountInput, a "," read as a "." at the keystroke (review verdict on head defec3d, must-fix 1)', () => {
  function Harness() {
    const [stored, setStored] = useState('');
    return <CountInput aria-label="count" inputMode="decimal" value={groupedCount(stored)} onChange={countChangeHandler(stored, setStored)} />;
  }

  it('reads a single typed "," as a ".", never a thousands separator', () => {
    render(<Harness />);
    const field = screen.getByLabelText('count') as HTMLInputElement;
    field.focus();
    type(field, '1');
    type(field, ',');
    expect(field.value).toBe('1.');
  });

  it('never turns "1,250" (meant as 1.25) into a stored integer, typing a 5th digit at the end', () => {
    render(<Harness />);
    const field = screen.getByLabelText('count') as HTMLInputElement;
    field.focus();
    for (const key of ['1', ',', '2', '5', '0']) type(field, key);
    expect(field.value).toBe('1.250');
    type(field, '5');
    expect(field.value).toBe('1.2505');
  });

  it('never turns "1,250" into a stored integer either, typing a digit at the very start', () => {
    render(<Harness />);
    const field = screen.getByLabelText('count') as HTMLInputElement;
    field.focus();
    for (const key of ['1', ',', '2', '5', '0']) type(field, key);
    field.setSelectionRange(0, 0);
    type(field, '2');
    expect(field.value).toBe('21.250');
  });

  it('leaves a paste or other multi-character insert for the usual comma-stripping, dot and all', () => {
    render(<Harness />);
    const field = screen.getByLabelText('count') as HTMLInputElement;
    field.focus();
    type(field, '30,000', 'insertFromPaste');
    expect(field.value).toBe('30,000');
  });
});
