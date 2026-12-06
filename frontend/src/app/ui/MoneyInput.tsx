import { useEffect, useRef, useState, type ChangeEvent, type FocusEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import { formatMinor } from '../../components/money';
import { Field } from './Field';

// The one amount field (#520, #1021, docs/ui-rules.md rules 8 and 11): Uganda shillings in whole numbers, the numeric
// keypad on a phone, and the thousands separators drawn as the person types (3 -> 30 -> 300 -> 3,000 -> 30,000), with the
// cursor kept after the same digit once the separators move. A pasted "30000", "30,000" or "UGX 30,000" all give 30,000,
// what follows a point (cents) dropped, never run into the whole number; a typed "." does nothing instead, the same as a
// typed letter, and every digit typed after it is swallowed too (review round 2, finding 1), filtered on the keystroke's
// `beforeinput`, not `keydown` (review round 2, finding 2: an Android soft keyboard reports every keydown as
// `key: "Unidentified"`, so a keydown-based filter never sees it). `MoneyAmountInput` is the bare input, shared by
// every money field in the app: `MoneyInput` wraps it with `Field` and the UGX badge for a labelled field of its own; a
// screen with its own label and layout (the Sell screen's line price, Buy stock's cost and price) drops `MoneyAmountInput`
// straight into its markup instead, so the one grouping and caret logic is never written twice. The look is .money-input in
// src/app/ui/kit.css, and .money-amount-input (base.css) keeps the bare input's figures tabular wherever it is dropped in.

// 15 digits stays a safe integer.
const MAX_DIGITS = 15;

/** The digits typed, grouped in thousands ("1250000" becomes "1,250,000"); empty stays empty. */
export function grouped(digits: string): string {
  return digits === '' ? '' : formatMinor(Number(digits), 'UGX').replace(/^UGX /, '');
}

/**
 * What a person typed or pasted, down to the plain digits it means: "30000", "30,000" and "UGX 30,000" all give "30000".
 * Whatever follows a point (cents) is dropped, never run into the whole number, and a leading zero before another digit
 * goes. Capped at MAX_DIGITS so a run-away paste stays a safe integer.
 */
export function moneyDigits(raw: string): string {
  const whole = raw.split('.')[0] ?? '';
  return whole.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, MAX_DIGITS);
}

/** Where `digitsBefore` digits of `groupedText` end: the index right after the same digit, whatever separators sit before it. */
function caretAfter(groupedText: string, digitsBefore: number): number {
  let at = 0;
  for (let seen = 0; at < groupedText.length && seen < digitsBefore; at++) if (/\d/.test(groupedText[at] ?? '')) seen++;
  return at;
}

/**
 * The caret `MoneyAmountInput` puts back after a change (#1021): `raw` is the input's value right after the browser's own
 * edit, `caret` where it left the cursor in that same `raw`. Finds how many digits of `raw` sit at or before the caret,
 * then where that many digits end in the freshly grouped text, so typing or deleting in the middle keeps the cursor after
 * the same digit instead of jumping to the end.
 */
export function nextCaret(raw: string, caret: number): number {
  const whole = raw.split('.')[0] ?? '';
  const at = Math.min(caret, whole.length);
  const digitsBefore = Math.min(moneyDigits(raw).length, moneyDigits(whole.slice(0, at)).length);
  return caretAfter(grouped(moneyDigits(raw)), digitsBefore);
}

// JUSTIFICATION-A3: the review verdict on head 793a6e2 (must-fix 1 and 2) needs the same grouping-with-caret shape
// above, reused by sale-change.tsx and the ui.tsx/stocktake count fields rather than a second copy of it.
/**
 * Groups every run of digits before the first point in `text` by thousands, leaving a sign, a letter or anything
 * else exactly where it was ("-5000" becomes "-5,000", "20000.50" becomes "20,000.50"): for a value `moneyDigits`
 * cannot be used on (one still carrying its own sign or point, review round 9) because grouping it is still owed
 * even while it reads as invalid money or a plain count. Everything from the first point onward (the cents, a part
 * pack) is left untouched, never grouped, the same as `groupedCount` once a point is typed (review verdict on head
 * a8d990a, should-fix 2: grouping a run after the point too turned "20000.5000" into "20,000.5,000").
 */
export function groupDigitRuns(text: string): string {
  const dot = text.indexOf('.');
  const whole = dot === -1 ? text : text.slice(0, dot);
  const rest = dot === -1 ? '' : text.slice(dot);
  return whole.replace(/\d+/g, (run) => run.replace(/\B(?=(\d{3})+(?!\d))/g, ',')) + rest;
}

/**
 * The caret to put back after `groupDigitRuns` (or `groupedCount` below) changes how many commas sit in the text,
 * the same idea as `nextCaret` but counting every character that is not a comma, since the value here may carry a
 * sign, a point or a letter rather than only digits: `raw` is the field's value right after the edit, `caret` where
 * it left the cursor in that same `raw`, `shown` the freshly grouped text to place the caret into.
 */
export function nextCaretKept(raw: string, caret: number, shown: string): number {
  const kept = raw.slice(0, caret).replace(/,/g, '').length;
  let at = 0;
  for (let seen = 0; at < shown.length && seen < kept; at++) if (shown[at] !== ',') seen++;
  return at;
}

/**
 * Whether every comma in `text` sits where `groupDigitRuns` itself would put one, a trailing segment of 3 or more
 * digits (review verdict on head 51596da, must-fix 1): a soft keypad whose own decimal key types "," (some locales'
 * do) never produces that shape, a single short segment after the comma instead ("2,5"), so it is never mistaken
 * for one of our own thousands separators and silently stripped into a different, 10x count.
 */
function looksGrouped(text: string): boolean {
  const dot = text.indexOf('.');
  const parts = (dot === -1 ? text : text.slice(0, dot)).split(',');
  return parts.every((p) => /^\d+$/.test(p)) && parts.slice(1).every((p) => p.length >= 3);
}

/**
 * A typed count or quantity, never money (issue #1021 point 2): grouped by thousands the same as an amount while it
 * reads as a whole number, shown exactly as typed from the moment a decimal point appears (a part pack keeps its own
 * digits; `parseCount`/`parseQty` read at most three of them, and grouping a fraction has no meaning here). Review
 * verdict on head fadcf20, should-fix 6: once a comma the person typed is already stored (`looksGrouped` false for
 * it), it is shown exactly as stored, never regrouped around it ("12345,6" never becomes the more confusing
 * "12,345,6"), since a comma in that shape can never be one of our own.
 */
export function groupedCount(stored: string): string {
  if (stored.includes('.')) return stored;
  return looksGrouped(stored) ? groupDigitRuns(stored) : stored;
}

/**
 * Whether `value` holds a comma that is not ours: `groupDigitRuns` applied to its own clean digits reproduces every
 * comma we would ever draw from them, so if that does not give `value` back exactly, at least one comma in it is
 * the person's own (review verdict on head b83a72b, must-fix 1: a plain `previous.includes(',')` latch could itself
 * be set by our own comma, carried into storage for one edit by a near-miss shape `looksGrouped` does not cover, a
 * typed "," right after an already-grouped "1,500" then backspaced away leaves `previous` as "1,500," for one edit;
 * that latched on our own comma and never let go. Checking the shape instead, not merely whether one exists, means
 * the very next edit that no longer carries an unexplained comma unlatches on its own).
 */
function hasForeignComma(value: string): boolean {
  return value.includes(',') && groupDigitRuns(value.replace(/,/g, '')) !== value;
}

/**
 * The digits to commit for a typed count or quantity, before any caret adjustment: a comma `looksGrouped` is our
 * own display's, stripped back out before `parseCount`/`parseQty` ever see it, unless `previous` (the value already
 * committed, before this edit) already holds a foreign one, in which case this one is never ours either, however it
 * now looks, and every edit after it must keep reading the raw text whole.
 */
export function countDigits(raw: string, previous: string): string {
  if (hasForeignComma(previous)) return raw;
  return looksGrouped(raw) ? raw.replace(/,/g, '') : raw;
}

/**
 * The onChange for a typed count or quantity field shown through `groupedCount`: commits `countDigits(raw,
 * previous)` above (`previous` is the field's own current value, read by the caller, same as any other controlled
 * field), and keeps the caret after the same character once the separators move, the same way `MoneyAmountInput`
 * does for an amount.
 */
export function countChangeHandler(previous: string, commit: (digits: string) => void): (e: ChangeEvent<HTMLInputElement>) => void {
  return (e) => {
    const input = e.target;
    const raw = input.value;
    const v = countDigits(raw, previous);
    commit(v);
    if (v.includes('.')) return;
    const at = nextCaretKept(raw, input.selectionStart ?? raw.length, groupDigitRuns(v));
    requestAnimationFrame(() => {
      if (document.activeElement === input) input.setSelectionRange(at, at);
    });
  };
}

/**
 * A typed count or quantity field (issue #1021 point 2): the same bare `<input>` a screen already draws, wrapped
 * only to translate a single typed "," into "." on its own native `beforeinput` (review verdict on head defec3d,
 * must-fix 1): our own grouping never needs the person to type a thousands separator, so a single "," keystroke can
 * only ever be a locale's own decimal key (some do type one there), never ambiguous with one of our own the way an
 * after-the-fact check of the stored text still was once a foreign comma's own fraction happened to land on exactly
 * 3 digits. A paste or any other multi-character insert is left untouched, for `countChangeHandler`'s own
 * comma-stripping to normalise the same way as before. `value` is the text to show (already run through
 * `groupedCount`), `onChange` the field's own handler (`countChangeHandler`, or the ladder's own inline one); pass
 * the rest of an `<input>`'s props straight through.
 */
export function CountInput({ value, onChange, ...rest }: {
  value: string;
  onChange: (e: ChangeEvent<HTMLInputElement>) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const onBeforeInput = (e: InputEvent) => {
      if (e.data !== ',' || e.inputType !== 'insertText') return;
      e.preventDefault();
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? start;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, el.value.slice(0, start) + '.' + el.value.slice(end));
      el.setSelectionRange(start + 1, start + 1);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    el.addEventListener('beforeinput', onBeforeInput);
    return () => el.removeEventListener('beforeinput', onBeforeInput);
  }, []);
  return <input {...rest} ref={inputRef} value={value} onChange={onChange} />;
}

/**
 * The bare grouped amount input (#1021) shared by every money field in the app: `value` is the plain digit string the
 * caller stores (empty for none), and `onChange` hands back the same, whatever was typed or pasted. Groups live, keeps the
 * cursor after the same digit once the separators move, opens the numeric keypad, and drops in anywhere a screen already
 * has its own label (pass the rest of an `<input>`'s props, such as `id`, `aria-invalid` and `readOnly`, straight through).
 */
export function MoneyAmountInput({ value, onChange, className, onBlur, ...rest }: {
  value: string;
  onChange: (digits: string) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'>) {
  const [text, setText] = useState(grouped(moneyDigits(value)));
  const shown = moneyDigits(text) === moneyDigits(value) ? text : grouped(moneyDigits(value));
  const inputRef = useRef<HTMLInputElement | null>(null);

  // A keystroke is only ever a digit (#1021; review round 2, findings 1 and 2), filtered on the element's own
  // native `beforeinput`, added by hand rather than through React's `onBeforeInput` (which some browsers still
  // reach by replaying `keypress`/`textInput`/`compositionend`, not the real event an Android soft keyboard gives):
  // an Android soft keyboard (Gboard and others) reports every keydown as `key: "Unidentified"`, so a keydown-based
  // check never sees it, while the native `beforeinput` still carries the real character about to land, on a
  // physical keyboard or a phone's alike. A paste, a drop (`insertFromPaste`, `insertFromDrop`) or any other insert
  // of more than one character (a clipboard chip, autofill, voice input: none of these is a single keystroke, and
  // Gboard's clipboard chip and voice input commit as plain `insertText`, not `insertFromPaste`, review round 5,
  // finding 1) is let through untouched here, so moneyDigits below can still normalise it, dot and all ("12,500.00"
  // pasted keeps the 12,500 before it); every `beforeinput` sets `pasteRef` fresh, true for one of these, false for
  // anything else, so `change` below always reads the right value for the edit it is handling and never a stale
  // one left over from an earlier edit whose own `change` never fired (review round 5, finding 2). Typing a single
  // "." does nothing, the same as a typed letter, and once one is attempted every digit typed after it is swallowed
  // too, cents dropped rather than silently run into the whole number, until a real edit goes through and clears
  // the block.
  const blockedRef = useRef(false);
  const pasteRef = useRef(false);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const onBeforeInput = (e: InputEvent) => {
      if (e.inputType === 'insertFromPaste' || e.inputType === 'insertFromDrop') {
        pasteRef.current = true;
        return;
      }
      const data = e.data;
      if (data == null) { pasteRef.current = false; return; } // a deletion: nothing to filter
      // Review round 6, finding 5: a composing keyboard can also deliver more than one character at a time
      // (`insertCompositionText`), which is not a bulk insert the way a clipboard chip or autofill is; treating it
      // as one would let a composed "125." through unfiltered, the same bypass finding 1 fixed for a single "."
      if (data.length > 1 && e.inputType !== 'insertCompositionText') { pasteRef.current = true; return; } // a bulk insert, not one keystroke: let normalise it
      pasteRef.current = false;
      if (!/^\d+$/.test(data)) {
        e.preventDefault();
        if (data.includes('.')) blockedRef.current = true;
        return;
      }
      if (blockedRef.current) e.preventDefault();
    };
    // Review round 4, finding M2: moving the caret by hand, not only by typing, means the digits on either side of
    // it are no longer the ones a dot was just attempted between, so the block clears there too; a select-all is
    // the same move at both ends of the field at once (review round 4's nice-to-have).
    const clearBlock = () => { blockedRef.current = false; };
    const onKeyDown = (e: KeyboardEvent) => {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) clearBlock();
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') clearBlock();
    };
    el.addEventListener('beforeinput', onBeforeInput);
    el.addEventListener('pointerdown', clearBlock);
    el.addEventListener('keydown', onKeyDown);
    return () => {
      el.removeEventListener('beforeinput', onBeforeInput);
      el.removeEventListener('pointerdown', clearBlock);
      el.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // Review round 3, finding 2: a composing keyboard can send a `beforeinput` that is not cancelable
  // (`insertCompositionText`), so the native listener above cannot always stop a "." before it lands; detected the
  // same way once it does, straight from what was actually committed, so it still re-arms the block (cents still
  // dropped, not run into the whole number) rather than the dot silently clearing it. Review round 4, finding M1: a
  // paste normalised here the same way (a point of its own, kept rather than typed) must not arm the block, so a
  // digit typed right after pasting is never swallowed; `pasteRef`, freshly set by the listener above for every
  // edit, tells the two apart. Review round 3, finding 3: the block is cleared on blur too, so stepping away
  // mid-attempt (to another field, and back) never leaves a later keystroke swallowed with no visible cause.
  const change = (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const pasted = pasteRef.current;
    blockedRef.current = !pasted && input.value.includes('.');
    const digits = moneyDigits(input.value);
    const at = nextCaret(input.value, input.selectionStart ?? input.value.length);
    setText(grouped(digits));
    onChange(digits);
    requestAnimationFrame(() => {
      if (document.activeElement === input) input.setSelectionRange(at, at);
    });
  };

  const blur = (e: FocusEvent<HTMLInputElement>) => {
    blockedRef.current = false;
    onBlur?.(e);
  };

  return (
    <input
      {...rest}
      ref={inputRef}
      className={className ? `money-amount-input ${className}` : 'money-amount-input'}
      inputMode="numeric"
      autoComplete="off"
      enterKeyHint="done"
      value={shown}
      onChange={change}
      onBlur={blur}
    />
  );
}

export function MoneyInput({ label, valueMinor, onChange, hint, error, showError, required, id, tour }: {
  label: string;
  valueMinor: number | null;
  onChange: (minor: number | null) => void;
  hint?: ReactNode;
  error?: string | null;
  showError?: boolean;
  required?: boolean;
  id?: string;
  tour?: string;
}) {
  return (
    <Field
      label={
        <>
          {label}
          <span className="visually-hidden"> in UGX</span>
        </>
      }
      required={required}
      hint={hint}
      error={error}
      showError={showError}
      id={id}
      className="money-field"
      control={(props) => (
        <span className="money-input" data-tour={tour}>
          <span className="money-input-currency" aria-hidden="true">
            UGX
          </span>
          <MoneyAmountInput
            {...props}
            value={valueMinor === null ? '' : String(valueMinor)}
            onChange={(digits) => onChange(digits === '' ? null : Number(digits))}
          />
        </span>
      )}
    />
  );
}
