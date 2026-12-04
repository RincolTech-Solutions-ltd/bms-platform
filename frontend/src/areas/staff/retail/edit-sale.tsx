import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { retail, type Sale } from '../../../api/retail';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Hint } from '../../../app/ui/Hint';
import { useStaff } from '../context';
import {
  EDIT_ALLOWED, EDIT_METHODS, EDIT_REFUSED, blankEdit, buildEditRequest, editBlocked, editFailureWords, editMovedOn, editProblem, editedWords, lineTotal, newTotal, type EditForm, type EditMethod,
} from './edit-sale-state';
import { usePersistedDraft } from './idempotency';
import { SALE_VOID, holdsAt } from './permissions';
import { showDate } from './transfers';
import { Problem, Success, money } from './ui';

// Edit this sale (issue #1010, ADR-044, the sale's counterpart of Edit on a delivery): fix a wrong price or quantity on the same date,
// without deleting the sale first. Underneath, the server voids the sale and records the corrected one in one call, with the same date,
// so a refusal changes nothing. The server checks every rule again; the screen says each in plain words.

const SALE_CREATE = 'retail.sale.create';

/** The edit form: each line's quantity and price, how it was paid, why, and what the corrected sale comes to before anything is sent. */
export function EditSaleFormView({ sale, form, today, busy, error, onChange, onSubmit, onCancel }: {
  sale: Sale;
  form: EditForm;
  today: string;
  busy?: boolean;
  error?: unknown;
  onChange: (form: EditForm) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const problem = editProblem(form, sale);
  const total = newTotal(form);
  const was = sale.total_minor ?? 0;
  const difference = total === null ? null : total - was;
  const id = `edit-${sale.id ?? ''}`;
  return (
    <form
      className="stack"
      aria-label="Edit this sale"
      onSubmit={(e) => {
        e.preventDefault();
        if (problem === null && !busy) onSubmit();
      }}
    >
      <h3>Edit this sale</h3>
      <Hint>{EDIT_ALLOWED}</Hint>
      <Hint>{EDIT_REFUSED}</Hint>
      {form.lines.map((line, i) => {
        const source = sale.lines?.[i];
        const lineSum = lineTotal(line);
        return (
          <fieldset key={line.lineNo} className="stack" data-testid={`edit-line-${line.lineNo}`}>
            <legend>{source?.description ?? `Line ${line.lineNo}`}{source?.sale_unit ? ` (${source.sale_unit})` : ''}</legend>
            <label htmlFor={`${id}-qty-${line.lineNo}`}>Quantity</label>
            <input id={`${id}-qty-${line.lineNo}`} inputMode="decimal" value={line.qty} onChange={(e) => onChange({ ...form, lines: form.lines.map((l, j) => (j === i ? { ...l, qty: e.target.value } : l)) })} />
            <label htmlFor={`${id}-price-${line.lineNo}`}>Selling price</label>
            <input id={`${id}-price-${line.lineNo}`} inputMode="numeric" value={line.price} onChange={(e) => onChange({ ...form, lines: form.lines.map((l, j) => (j === i ? { ...l, price: e.target.value } : l)) })} />
            <p className="num" data-testid={`edit-line-total-${line.lineNo}`}>Line total {lineSum === null ? '' : money(lineSum)}</p>
          </fieldset>
        );
      })}
      {form.method !== null && (
        <>
          <label htmlFor={`${id}-method`}>Paid by</label>
          <select id={`${id}-method`} value={form.method} onChange={(e) => onChange({ ...form, method: e.target.value as EditMethod })}>
            {EDIT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </>
      )}
      <label htmlFor={`${id}-reason`}>Why is it being changed?</label>
      <input id={`${id}-reason`} value={form.reason} maxLength={300} onChange={(e) => onChange({ ...form, reason: e.target.value })} />
      <p className="num" data-testid="edit-sale-review">
        {total === null
          ? 'Fill in every quantity and price to see the new total.'
          : `Total was ${money(was)}, will be ${money(total)}${difference === 0 ? '' : ` (${difference! > 0 ? 'up' : 'down'} ${money(Math.abs(difference!))})`}. Dated ${showDate(sale.sale_date)}; the money change is recorded today, ${showDate(today)}.`}
      </p>
      {problem && <p role="alert" className="rt-flag">{problem}</p>}
      <Problem error={error} />
      <p className="cluster">
        <BusyButton type="submit" className="rt-primary" busy={busy === true} notReady={problem !== null}>Save the corrected sale</BusyButton>
        <button type="button" /* busy-exempt: keep waits for the edit */ className="btn-ghost" disabled={busy} onClick={onCancel}>Keep the sale as it is</button>
      </p>
    </form>
  );
}

/**
 * Edit a completed sale (retail.sale.void and retail.sale.create at the sale's branch, issue #1010). A sale that cannot be edited says why;
 * returns and customer orders are only known to the server, which refuses with sale_has_returns and sale_from_order. Nothing shows for
 * anyone else. One request however often the button is pressed, and a retry repeats the form's Idempotency-Key.
 */
export function EditSaleAction({ sale, today }: { sale: Sale; today: string }) {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const saleId = sale.id ?? '';
  const { key, draft, setDraft, discard } = usePersistedDraft<EditForm>(`sale-edit:${me.user_id ?? ''}:${saleId}`, blankEdit(sale));
  const sending = useRef(false);
  const send = useMutation({
    mutationFn: () => retail.editSale(saleId, buildEditRequest(draft, sale), key),
    onSuccess: (made) => {
      discard();
      setOpen(false);
      setDone(editedWords(sale.sale_no, made.sale_no));
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    onError: (error) => {
      if (editMovedOn(error)) void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    onSettled: () => { sending.current = false; },
    meta: { success: (made: Sale) => editedWords(sale.sale_no, made.sale_no) },
  });
  if (done) return <Success>{done}</Success>;
  if (sale.status !== 'completed' || !holdsAt(me, SALE_VOID, sale.branch_id) || !holdsAt(me, SALE_CREATE, sale.branch_id)) return null;
  const blocked = editBlocked(sale);
  if (blocked) return <p className="hint" data-testid="edit-blocked">{blocked}</p>;
  if (!open) return <p><button type="button" className="btn-sm" onClick={() => { send.reset(); setOpen(true); }}>Edit this sale</button></p>;
  return (
    <EditSaleFormView
      sale={sale}
      form={draft}
      today={today}
      busy={send.isPending}
      error={editFailureWords(send.error)}
      onChange={setDraft}
      onSubmit={() => {
        if (sending.current) return;
        sending.current = true;
        send.mutate();
      }}
      onCancel={() => { discard(); setOpen(false); }}
    />
  );
}
