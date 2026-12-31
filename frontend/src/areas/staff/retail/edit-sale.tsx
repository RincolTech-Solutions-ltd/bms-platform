import { HowPaid, MONEY_WAYS } from '../../../app/ui/HowPaid';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { OnlineOnly } from '../../../offline/keep-entry';
import { useEffect, useRef, useState } from 'react';
import { retail, type Sale } from '../../../api/retail';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Hint } from '../../../app/ui/Hint';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { useStaff } from '../context';
import {
  EDIT_ALLOWED, EDIT_REFUSED, blankEdit, buildEditRequest, editBlocked, editFailureWords, editMovedOn, editProblem, editedWords, floorCheckLines, lineTotal, newTotal, type EditForm,
} from './edit-sale-state';
import { mayForget } from '../../../offline/keep-entry';
import { MaybeSaved, SentEarlier } from './clear-form';
import { usePersistedDraft } from './idempotency';
import { PRICE_BELOW_COST, SALE_VOID, holdsAt } from './permissions';
import { PRICE_FLOOR_CONFIRM, PRICE_FLOOR_MESSAGE, PRICE_FLOOR_UNKNOWN_MESSAGE, useFloorChecks } from './price-floor-state';
import { showDate } from './transfers';
import { Problem, buttonAmount, money } from './ui';
import { ReasonField, useChangeReasons } from './change-reasons';
import { Amounts } from '../../../components/Amounts';
import { ActionBar, ActionWords, Answers } from '../../../app/ui/ActionBar';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useLateWords, useTypedBox, type TypedBox } from '../../../app/ui/late-words';

// Edit this sale (issue #1010, ADR-044, the sale's counterpart of Edit on a delivery): fix a wrong price or quantity on the same date,
// without deleting the sale first. Underneath, the server voids the sale and records the corrected one in one call, with the same date,
// so a refusal changes nothing. The server checks every rule again; the screen says each in plain words.

const SALE_CREATE = 'retail.sale.create';

/** A line's price, with why it is refused: said once the box is left, as on Sell (issue #1795), and Save goes to it from the start. */
function EditPrice({ id, testId, typed, value, refused, onChange }: { id: string; testId: string; typed: TypedBox; value: string; refused: string | null; onChange: (v: string) => void }) {
  const said = useLateWords(typed, refused, new RegExp(`^${id}$`));
  return (
    <>
      <label htmlFor={id}>Selling price</label>
      <MoneyAmountInput id={id} value={value} aria-invalid={said !== null} data-needed={refused !== null || undefined} onChange={onChange} />
      {said && <p role="alert" className="rt-flag" data-testid={testId}>{said}</p>}
    </>
  );
}

/** The edit form: each line's quantity and price, how it was paid, why, and what the corrected sale comes to before anything is sent. */
export function EditSaleFormView({ sale, form, today, busy, error, floorOk, floorAskable, floorChecking, floorWords, floorConfirm = PRICE_FLOOR_CONFIRM, mayBelowCost, onChange, onSubmit, onCancel }: {
  sale: Sale;
  form: EditForm;
  today: string;
  busy?: boolean;
  error?: unknown;
  /** Issue #1022: the live check's answer per line; false means it fails the minimum profit floor. */
  floorOk?: (boolean | null)[];
  /** Issue #1022: which lines the check is actually asking about, by position; see {@link ../price-floor-state}'s FloorChecks. */
  floorAskable?: boolean[];
  /** Issue #1022: the debounced check has not yet settled on the current prices; for a below_cost holder this blocks Save
   * the same as a failed line, so they cannot tap Save inside the debounce window and skip the confirm it would have asked
   * for (the server would otherwise accept a below-floor price from them silently). A non-holder needs no such wait: the
   * server already refuses a below-floor price from them either way. */
  floorChecking?: boolean;
  /** Issue #1064: per line, the words under a refused price, by the rule the server applied; the old words when absent. */
  floorWords?: (string | null)[];
  /** Issues #1064 and #1787: the words of the button that saves it all the same, by the rule that refused the first refused line. */
  floorConfirm?: string;
  /** Issue #1022: retail.price.below_cost at the sale's branch; still needs one more confirm, never silently bypassed. */
  mayBelowCost?: boolean;
  onChange: (form: EditForm) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const floorBadCount = (floorOk ?? []).filter((ok) => ok === false).length;
  // Issue #1022: a below_cost holder must confirm once more for an askable line the check could not clear, not only
  // one it clearly failed: a rate-limited or unreachable answer (null, settled) is never a reason to go ahead silently.
  const floorUnresolvedCount = (floorOk ?? []).filter((ok, i) => floorAskable?.[i] && ok !== true).length;
  const floorProblem = mayBelowCost && floorChecking
    ? 'Checking the selling price...'
    : !mayBelowCost && floorBadCount > 0
      ? `Fix the price on ${floorBadCount} line${floorBadCount === 1 ? '' : 's'}.`
      : null;
  const reasonsAsked = useChangeReasons();
  const problem = floorProblem ?? editProblem(form, sale, reasonsAsked);
  const total = newTotal(form);
  const was = sale.total_minor ?? 0;
  const difference = total === null ? null : total - was;
  const id = `edit-${sale.id ?? ''}`;
  const typed = useTypedBox();
  // What the words are about: the prices the live check answers for, a line that cannot be read, or the reason.
  const about = floorProblem !== null ? /-price-/ : total === null ? /-(qty|price)-/ : /-reason$/;
  const said = useLateWords(typed, problem, about);
  const [confirmBelowFloor, setConfirmBelowFloor] = useState(false);
  useEffect(() => setConfirmBelowFloor(false), [JSON.stringify(floorOk)]);
  return (
    <form
      className="stack"
      aria-label="Edit this sale"
      {...typed.on}
      onSubmit={(e) => {
        e.preventDefault();
        if (problem !== null || busy) return;
        if (floorUnresolvedCount > 0 && mayBelowCost && !confirmBelowFloor) {
          setConfirmBelowFloor(true);
          return;
        }
        onSubmit();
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
            <EditPrice
              id={`${id}-price-${line.lineNo}`} testId={`edit-price-floor-${i}`} typed={typed} value={line.price}
              refused={floorOk?.[i] === false ? floorWords?.[i] ?? PRICE_FLOOR_MESSAGE : null}
              onChange={(v) => onChange({ ...form, lines: form.lines.map((l, j) => (j === i ? { ...l, price: v } : l)) })}
            />
            <p className="num" data-testid={`edit-line-total-${line.lineNo}`}>Line total <Amounts>{lineSum === null ? '' : money(lineSum)}</Amounts></p>
          </fieldset>
        );
      })}
      {form.method !== null && (
        <HowPaid id={`${id}-method`} ways={MONEY_WAYS} value={form.method} onChange={(method) => onChange({ ...form, method })} />
      )}
      <ReasonField id={`${id}-reason`} label="Why is it being changed?" value={form.reason} onChange={(reason) => onChange({ ...form, reason })} asked={reasonsAsked} />
      <p className="num" data-testid="edit-sale-review">
        <Amounts>{total === null
          ? 'Fill in every quantity and price to see the new total.'
          : `Total was ${money(was)}, will be ${money(total)}${difference === 0 ? '' : ` (${difference! > 0 ? 'up' : 'down'} ${money(Math.abs(difference!))})`}. Dated ${showDate(sale.sale_date)}; the money is recorded today, ${showDate(today)}, in today's takings and deleted sales; that day's totals stay as they were.`}</Amounts>
      </p>
      {said && <p role="alert" className="rt-flag">{said}</p>}
      <Problem error={error} />
      {confirmBelowFloor ? (
        <div role="alert" className="alert alert-warning" data-testid="edit-confirm-below-floor">
          <p>{floorBadCount > 0 ? (floorWords?.find((w) => w !== null) ?? PRICE_FLOOR_MESSAGE) : PRICE_FLOOR_UNKNOWN_MESSAGE}</p>
          <Answers>
            <BusyButton type="submit" className="btn-danger" busy={busy === true}>{floorConfirm}</BusyButton>
            <button type="button" onClick={() => setConfirmBelowFloor(false)}>Cancel</button>
          </Answers>
        </div>
      ) : (
        <ActionBar>
          <button type="button" /* busy-exempt: keep waits for the edit */ className="btn-ghost" disabled={busy} onClick={onCancel}>Keep the sale as it is</button>
          <BusyButton type="submit" className="rt-primary" busy={busy === true} notReady={problem !== null}><ActionWords amount={buttonAmount(total)}>Save the corrected sale</ActionWords></BusyButton>
        </ActionBar>
      )}
    </form>
  );
}

/**
 * Edit a completed sale (retail.sale.void and retail.sale.create at the sale's branch, issue #1010). A sale that cannot be edited says why;
 * returns and customer orders are only known to the server, which refuses with sale_has_returns and sale_from_order. Nothing shows for
 * anyone else. One request however often the button is pressed, and a retry repeats the form's Idempotency-Key.
 */
export function EditSaleAction({ sale }: { sale: Sale }) {
  const today = useBusinessToday();
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const saleId = sale.id ?? '';
  const { key, draft, setDraft, discard } = usePersistedDraft<EditForm>(`sale-edit:${me.user_id ?? ''}:${saleId}`, blankEdit(sale));
  // Issue #1022: the live floor check, one question per line, at the branch the sale belongs to; called unconditionally,
  // before the early returns below, so this component's hook order never changes between renders. Enabled only while
  // the form is actually open: a list of sales otherwise mounts one of these per row, which would ask the live check
  // (and spend its rate limit, issue #1025 review) for every sale a manager merely scrolls past.
  const floorChecks = useFloorChecks(sale.branch_id ?? '', floorCheckLines(draft, sale), open);
  const reasonsAsked = useChangeReasons();
  const mayBelowCost = holdsAt(me, PRICE_BELOW_COST, sale.branch_id);
  const sending = useRef(false);
  const send = useMutation({
    mutationFn: () => retail.editSale(saleId, buildEditRequest(draft, sale, reasonsAsked), key),
    onSuccess: () => {
      discard();
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    onError: (error) => {
      if (!mayForget(error, key) || editMovedOn(error)) void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    onSettled: () => { sending.current = false; },
    meta: { success: (made: Sale) => editedWords(sale.sale_no, made.sale_no), what: `The change to ${sale.sale_no ? `sale ${sale.sale_no}` : 'the sale'}`, key },
  });
  if (sale.status !== 'completed' || !holdsAt(me, SALE_VOID, sale.branch_id) || !holdsAt(me, SALE_CREATE, sale.branch_id)) return null;
  const blocked = editBlocked(sale);
  if (blocked) return <p className="hint" data-testid="edit-blocked">{blocked}</p>;
  if (!open) return <OnlineOnly what="Editing a sale"><p><button type="button" className="btn-sm" onClick={() => { send.reset(); setOpen(true); }}>Edit this sale</button></p></OnlineOnly>;
  const settled = mayForget(send.error, key);
  return (
    <>
    <SentEarlier formKey={key} />
    {!send.isPending && !settled && <MaybeSaved sentKey={key} error={send.error} onClear={() => { discard(); send.reset(); }} />}
    <EditSaleFormView
      sale={sale}
      form={draft}
      today={today}
      busy={send.isPending}
      error={editFailureWords(send.error)}
      floorOk={floorChecks.ok}
      floorAskable={floorChecks.askable}
      floorChecking={floorChecks.checking}
      floorWords={floorChecks.words}
      floorConfirm={floorChecks.confirm}
      mayBelowCost={mayBelowCost}
      onChange={setDraft}
      onSubmit={() => {
        if (sending.current) return;
        sending.current = true;
        send.mutate();
      }}
      onCancel={() => { if (settled) discard(); setOpen(false); }}
    />
    </>
  );
}
