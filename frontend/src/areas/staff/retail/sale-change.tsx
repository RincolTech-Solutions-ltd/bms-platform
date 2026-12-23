import type { ChangeEvent } from 'react';
import { RETAIL_CURRENCY, type Sale, type SalePayment } from '../../../api/retail';
import { Field, type FieldControlProps } from '../../../app/ui/Field';
import { grouped as groupDigits, groupDigitRuns, nextCaret, nextCaretKept } from '../../../app/ui/MoneyInput';
import { formatMinor } from '../../../components/money';
import { NOTES, changeDue, readReceived, receivedProblem, takesCash } from './sale-change-state';
import { Amounts } from '../../../components/Amounts';

// The amount received and the change to give (issue #346). Drawn by the sale form for a cash sale only;
// it keeps nothing itself: the text lives in the form's own state, so it goes with the form after each sale.

const grouped = (n: number) => formatMinor(n, RETAIL_CURRENCY).slice(RETAIL_CURRENCY.length + 1);

/**
 * The field, the quick notes and the change in large plain words. Nothing for mobile money, bank or credit. A wrong amount is said
 * under the field once it is left or Record sale is pressed (`showError`), never on each key (issue #1153: "Enter at least the
 * total" flashed under 5, 50, 500 while 5,000 was typed); the field is marked `data-needed` meanwhile, so a press of Record sale
 * still leads to it.
 */
export function ChangePanel({ method, total, text, onText, showError = false }: { method: SalePayment; total: number; text: string; onText: (v: string) => void; showError?: boolean }) {
  if (!takesCash(method)) return null;
  const r = readReceived(text);
  const problem = receivedProblem(method, total, text);
  // Grouped live as a whole number builds up (issue #1021), the same as every other amount box; readReceived
  // still needs the raw text to tell a negative, a decimal and a non-numeric entry apart (review #1021, #1029:
  // the owner's own screen), so the digit runs of one of those group too (the review verdict on head 793a6e2,
  // must-fix 1: "-5,000", "20,000.50"), its own sign, point and letters kept exactly where they were; nothing
  // shown for empty. Review verdict on head fcf6e33, must-fix 1: `text` can already carry a comma a previous
  // render grouped in, so it is stripped before regrouping, never regrouped comma-run by comma-run, which typing
  // or deleting past one (raw "-1,0000" or "-30,00") would otherwise mis-group ("-1,0,000", "-30,00").
  const shown = r.kind === 'ok' ? groupDigits(String(r.amount)) : r.kind === 'empty' ? '' : groupDigitRuns(text.replace(/,/g, ''));
  // Review round 6, finding 2: typing past a grouped display ("3,000" then "0") stores the separator typed into
  // along with it ("3,0000"); readReceived already strips it the same as a pasted one, so it was never actually
  // misread, but the stored text is kept as the plain digits whenever it reads as a whole number regardless, so
  // nothing but readReceived's own text ever needs to tell a comma from a digit.
  const change = (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const raw = input.value;
    const parsed = readReceived(raw);
    onText(parsed.kind === 'ok' ? String(parsed.amount) : raw);
    if (parsed.kind === 'empty') return;
    const caret = input.selectionStart ?? raw.length;
    const at = parsed.kind === 'ok' ? nextCaret(raw, caret) : nextCaretKept(raw, caret, groupDigitRuns(raw.replace(/,/g, '')));
    requestAnimationFrame(() => {
      if (document.activeElement === input) input.setSelectionRange(at, at);
    });
  };
  return (
    <fieldset data-tour="sale-change" data-testid="sale-change">
      <legend>Cash from the customer</legend>
      <Field
        id="amount-received"
        label="Amount received (UGX)"
        hint="Leave it empty if you do not need the change."
        error={problem}
        showError={showError}
        control={(props) => <ReceivedBox {...props} value={shown} placeholder={total > 0 ? grouped(total) : '0'} onChange={change} wrong={problem !== null} />}
      />
      <div className="rt-row">
        {NOTES.map((n) => (
          <button key={n} type="button" className="btn-sm" onClick={() => onText(String(n))}>{grouped(n)}</button>
        ))}
        <button type="button" className="btn-sm" disabled={total <= 0} onClick={() => onText(String(total))}>Exact</button>
      </div>
      {r.kind === 'ok' && problem === null && total > 0 && (
        <p className="rt-total" aria-live="polite" data-testid="change-due">
          <span>Change to give</span>
          <span><Amounts>{formatMinor(changeDue(total, r.amount), RETAIL_CURRENCY)}</Amounts></span>
        </p>
      )}
    </fieldset>
  );
}

/**
 * The amount box itself, the Field's control: a raw input (design-guard's money allowlist says why), marked `data-needed`
 * while the amount is wrong, so a press of Record sale leads to it before its error is shown.
 */
function ReceivedBox({ wrong, ...props }: FieldControlProps & { value: string; placeholder: string; onChange: (e: ChangeEvent<HTMLInputElement>) => void; wrong: boolean }) {
  return <input {...props} className="money-amount-input" inputMode="numeric" autoComplete="off" data-needed={wrong ? '' : undefined} />;
}

/** The receipt line of a cash sale: what the customer gave and the change. Display only; the sale is recorded at its total. */
export function ReceiptChange({ sale, received }: { sale: Sale; received?: number }) {
  if (received === undefined || sale.payment_method !== 'cash') return null;
  return (
    <p data-testid="receipt-change">
      Received <Amounts>{formatMinor(received, RETAIL_CURRENCY)}</Amounts>. Change given: <strong><Amounts>{formatMinor(changeDue(sale.total_minor ?? 0, received), RETAIL_CURRENCY)}</Amounts></strong>
    </p>
  );
}
