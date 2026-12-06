import { useState, type ReactNode } from 'react';
import { RetailError } from '../../../api/retail';
import { useOptionalStaff } from '../context';

/**
 * ADR-148 as amended (issue #1042, FR-RET-106): whether this business asks for a typed reason when something changes. Off unless
 * the Owner turned `require_change_reasons` on in Business set-up, as the server reads it: a profile without the field (one saved
 * on the phone before this change) does not ask either, so a seller offline is never stopped by a box the server would not
 * require. Outside the staff layout (a print view, a component drawn alone in a test) there is no business to read, and the
 * box keeps asking as every screen did before.
 */
export function useChangeReasons(): boolean {
  const staff = useOptionalStaff();
  return staff === null ? true : staff.me.require_change_reasons === true;
}

/**
 * The words a sale over the buyer's credit limit is confirmed with when no reason is asked for (ADR-148): the server refuses
 * the first save with nothing typed, so the seller is told, and the second save sends these, as the server keeps them.
 */
export const SOLD_OVER_LIMIT = 'Sold over the credit limit';

/** The request fields that carry a reason governed by the setting (ADR-148). */
const REASON_FIELDS = new Set(['reason', 'date_reason', 'variance_reason']);

/**
 * True when the server refused a change for want of a reason: the Owner has turned reasons on since this session read `/me`, so
 * the app reads `/me` again and the box shows as asked (issue #1042 review). Any refusal naming a reason field counts.
 */
export function refusedForReason(error: unknown): boolean {
  if (!(error instanceof RetailError)) return false;
  if (error.code === 'override_reason_required' || error.code === 'variance_reason_required') return true;
  const errors = error.problem?.errors;
  return Array.isArray(errors) && errors.some((e) => typeof e === 'object' && e !== null && REASON_FIELDS.has(String((e as { field?: unknown }).field)));
}

/** True when a typed reason is good enough: always when reasons are not asked for, else the screen's own rule. */
export const reasonGiven = (asked: boolean, ok: boolean): boolean => !asked || ok;

/**
 * The reason to send, trimmed: null while reasons are asked for and it is shorter than `min`. Not asked, it may be empty, and the
 * server keeps its fixed reason.
 */
export function reasonToSend(asked: boolean, text: string, min: number): string | null {
  const typed = text.trim();
  return !asked || typed.length >= min ? typed : null;
}

/**
 * The reason box of a change. Asked: the label and box the screen always had, checked by the screen's own rule. Not asked:
 * one small "Add a note" link that opens the same box as optional. What is typed is sent; nothing typed lets the server keep
 * its fixed reason, such as "Sold at another price" (ADR-148 decisions 2 and 5).
 */
export function ReasonField({ id, label, value, onChange, asked, invalid = false, maxLength = 300, hint }: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  asked: boolean;
  invalid?: boolean;
  maxLength?: number;
  hint?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (asked) {
    return (
      <>
        <label htmlFor={id}>{label}</label>
        <input id={id} value={value} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid} />
        {hint}
      </>
    );
  }
  if (!open && value === '') {
    return <p><button type="button" className="btn-sm" data-testid={`${id}-add-note`} onClick={() => setOpen(true)}>Add a note</button></p>;
  }
  return (
    <>
      <label htmlFor={id}>Note (optional)</label>
      <input id={id} value={value} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} />
    </>
  );
}
