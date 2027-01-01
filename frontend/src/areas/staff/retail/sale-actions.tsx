import { useMutation, useQueryClient } from '@tanstack/react-query';
import { formHas, newDayWords, newTimeWords, useChanging, useWhenLeft } from '../../../offline/being-changed';
import { OnlineOnly } from '../../../offline/keep-entry';
import { useEffect, useRef, useState } from 'react';
import { RETAIL_CURRENCY, RetailError, isWaiting, retail, type Sale } from '../../../api/retail';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { useWhileHere } from '../../../app/ui/still-here';
import { useOnTime } from '../../../app/ui/useOnTime';
import { useStaff } from '../context';
import { draftInProgress, usePersistedDraft, useWhenRestored, wasRestored, withChoices } from './idempotency';
import { MaybeSaved, SaveButton, SentEarlier, type EntryOf } from './clear-form';
import { keptOnSale } from './kept-payments';
import { PaymentFields } from './payment-fields';
import { BACKDATE, CREDIT_WRITE_OFF, SALE_VOID, holdsAt } from './permissions';
import {
  IMPORTED_FULL, IMPORTED_SHORT, MIN_REASON, BLANK_PAY, buildPayRequest, fullPay, importedAndOwing, keyReused, owedMinor, payFailureWords, payFormOf, payProblem,
  saleMovedOn, settledDate, takesPayment, voidBlocked, deleteReasonOf, type PayDraft, type PayForm,
  WRITE_OFF_CHECKER, WRITE_OFF_PENDING, canWriteOff, writeOffAlreadyPending, writeOffFailureWords, writeOffMovedOn, writeOffAmount, writeOffWarning, writeOffWords, } from './sale-actions-state';
import { Problem, Success, WaitingForApproval, buttonAmount, money } from './ui';
import { ReasonField, reasonToSend, useChangeReasons } from './change-reasons';
import { KeptOnPhone, OfflineFormNote, SentNotRead, isKept, mayForget, useEntrySave, useKeptShown } from '../../../offline/keep-entry';
import { useOutbox } from '../../../offline/offline-context';
import { keptWords } from '../../../offline/entries';
import { FORM_NOT_HERE, PaymentNotSaved, useNotSaved, withoutChanged } from '../../../offline/not-saved';
import { beingChanged, type OutboxItem } from '../../../offline/outbox';
import { keptEntries, notInRead, type Read } from '../../../offline/kept-money';
import { useReachWords } from '../../../offline/not-the-internet';
import { Amounts } from '../../../components/Amounts';
import { parseMinor } from '../../../components/money';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { NO_BOX, useLateWords, useTypedBox } from '../../../app/ui/late-words';

// Two actions on a sale, for a shop owner (issues #326 and #327): take a payment on a credit sale, from the credit sales list and from
// the sale itself, and void a sale from the sale itself. The API checks every rule again under the sale's lock; the screens only save a
// round trip and say each refusal in plain words (api/retail-errors.ts).

const SALE_CREATE = 'retail.sale.create';

/** The payment form: amount (the balance to start with), how it was paid and the date. `full` fixes the amount at the whole balance; `bar`: the form of its page, so its button is in the bar at the bottom. */
export function PayFormView({ sale, today, form, full, bar = false, busy, error, entry, todayOnly, onChange, onSubmit, onCancel }: {
  sale: Sale;
  today: string;
  /** Under the rule "when the buyer pays" a payment counts on the day it is entered, so it is dated today (ADR-043). */
  todayOnly?: boolean;
  form: PayForm;
  full: boolean;
  bar?: boolean;
  busy?: boolean;
  error?: unknown;
  /** What the outbox may hold of it (issue #1734). */
  entry?: EntryOf;
  onChange: (form: PayForm) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const id = `pay-${sale.id ?? ''}`;
  const shown = settledDate(full ? fullPay(form, sale) : form, todayOnly === true, today);
  const problem = payProblem(shown, sale, today);
  const typed = useTypedBox();
  // Words about the date are not about the amount: with the whole balance typed they would be the same (issue #1795).
  const aboutDate = problem !== null && problem === payProblem(fullPay(shown, sale), sale, today);
  const said = useLateWords(typed, problem, aboutDate ? NO_BOX : /-amount$/);
  const save = full ? 'Mark as paid' : 'Save payment';
  const cancel = <button type="button" /* busy-exempt: cancel waits for the payment */ className="btn-ghost" disabled={busy} onClick={onCancel}>Cancel</button>;
  const send = (
    <BusyButton type="submit" className="rt-primary" busy={busy === true} notReady={problem !== null}>
      {bar ? <ActionWords amount={buttonAmount(parseMinor(shown.amount, RETAIL_CURRENCY))}>{save}</ActionWords> : save}
    </BusyButton>
  );
  const main = entry ? <SaveButton {...entry} button={send} /> : send;
  return (
    <form
      className="stack"
      aria-label={full ? 'Mark as paid' : 'Record a payment'}
      {...typed.on}
      onSubmit={(e) => {
        e.preventDefault();
        if (problem === null && !busy) onSubmit();
      }}
    >
      <p className="hint">Still owes <Amounts>{money(owedMinor(sale))}</Amounts>.</p>
      <PaymentFields id={id} value={shown} today={today} from={sale.sale_date} todayOnly={todayOnly} fixedAmount={full} noteId="pay-today-only" onChange={(change) => onChange({ ...form, ...change })} />
      {said && <p role="alert" className="rt-flag"><Amounts>{said}</Amounts></p>}
      <Problem error={error} />
      {bar ? <ActionBar>{cancel}{main}</ActionBar> : <p className="cluster">{main}{cancel}</p>}
    </form>
  );
}

/** The name each way of paying keeps its draft under. */
export const payDraftOf = (userId: string | undefined, saleId: string | undefined, way: 'part' | 'full'): string => `sale-pay:${userId ?? ''}:${saleId ?? ''}:${way}`;

/**
 * Mounted only while the form is open. Each way of paying has its own draft and Idempotency-Key, so "Mark as paid" never reuses the key
 * of an earlier part payment whose answer was lost. A refusal that says the sale moved on reloads it; a reused key resets the form.
 */
export function PayPanel({ sale, full, bar = false, page, onDone, onPaid, onFirstTry, onKept }: { sale: Sale; full: boolean; bar?: boolean; /** The page that the form stands on, when that is not the sale's own: Fix leads there, from the list too. */ page?: { to: string; search?: Record<string, string> }; /** Closes the form: cancelled, or paid while it is still on the screen. */ onDone: () => void; /** Once the server has saved the payment, also when the form has left the screen since (issue #1568). */ onPaid?: (/** What the sale still owes, as the server answered. */ left?: number) => void; /** Just before a payment is sent for the first time. Not on a second try: the server may answer that with what it said to the first. */ onFirstTry?: () => void; /** Whether "Saved on this phone" is shown in the form's place. */ onKept?: (shown: boolean) => void }) {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const saleId = sale.id ?? '';
  // Read here, not taken from the list that draws it: a list left open past midnight would hand on yesterday (review of #1534).
  const today = useBusinessToday();
  // The server says a sale is counted when the buyer pays; its payment is then dated today whatever a stored draft holds (ADR-043).
  const todayOnly = sale.counted_when_paid === true;
  const draftOf = payDraftOf(me.user_id, saleId, full ? 'full' : 'part');
  // A form only looked at holds nothing the person chose, so it opens as new (one kept by an older app holds the day it was opened on).
  const { key, draft, setDraft, discard, name } = usePersistedDraft<PayDraft>(draftOf, BLANK_PAY, (saved) => (draftInProgress(draftOf) ? saved : BLANK_PAY));
  const form = payFormOf(draft, sale, today);
  // Issue #1055 (ADR-152): offline, or when the network drops, the payment is kept on the phone and keeps the day it was taken.
  const entries = useEntrySave();
  useWhenLeft(draftOf, entries.showKept);
  const changing = useChanging(key);
  const newDay = newDayWords(changing, todayOnly, today, holdsAt(me, BACKDATE, changing?.branchId)) ?? newTimeWords(changing, todayOnly ? today : form.paidOn, today);
  // A second press before the first request has started must not send a second one: the ref answers at once, the mutation state a render later.
  const sending = useRef(false);
  useKeptShown(entries.kept !== null, onKept);
  const whileHere = useWhileHere();
  const what = `The payment on ${sale.sale_no ? `sale ${sale.sale_no}` : 'the sale'}`;
  const send = useOnTime(useMutation({
    // Until the server refuses for certain, a second try sends the same day, also one nobody chose.
    onMutate: () => {
      if (!draft.tried) onFirstTry?.();
      setDraft((d) => ({ ...d, tried: { paidOn: form.paidOn } }));
    },
    mutationFn: () => {
      const taken = settledDate(full ? fullPay(form, sale) : form, todayOnly, today);
      const body = buildPayRequest(taken);
      return entries.save(
        {
          kind: 'sale-payment', path: `/api/v1/retail/sales/${saleId}/payments`, body: { ...body }, key, branchId: sale.branch_id ?? '',
          detail: sale.sale_no ? `sale ${sale.sale_no}` : undefined, amountMinor: body.amount_minor,
          fix: { to: `/staff/retail/sales/${saleId}`, ...page, draftName: name, draft: taken },
        },
        () => retail.paySale(saleId, body, key),
      );
    },
    onSuccess: (result) => {
      const replaced = entries.replaced();
      if (!replaced) discard();
      if (isKept(result)) return;
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      onPaid?.(result.sale_balance_minor);
      if (!replaced) whileHere(onDone);
    },
    onError: (error) => {
      const settled = mayForget(error, key);
      if (settled) setDraft((d) => ({ ...d, tried: undefined }));
      // It may be recorded: the sale is read again, so what it says it owes is what the server holds.
      if (!settled || saleMovedOn(error) || keyReused(error)) void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (keyReused(error) && !entries.replaced()) discard();
    },
    onSettled: () => { sending.current = false; },
    meta: {
      success: (result: { sale_balance_minor?: number; payment?: { amount_minor?: number } }) =>
        isKept(result) ? keptWords(result.kept) : (result.sale_balance_minor ?? 0) <= 0
          ? `${sale.sale_no ? `Sale ${sale.sale_no}` : 'Sale'} paid in full`
          : `${result.payment?.amount_minor !== undefined ? `Payment of ${money(result.payment.amount_minor)}` : 'Payment'} recorded${sale.sale_no ? ` on sale ${sale.sale_no}` : ''}`,
      what, key
    },
  }), {
    what,
    go: (pay) => {
      if (sending.current) return;
      sending.current = true;
      pay.mutate();
    },
    blocked: () => payProblem(settledDate(full ? fullPay(form, sale) : form, todayOnly, today), sale, today) !== null,
  });
  const settled = !draft.tried && mayForget(send.error, key);
  // An amount that was typed is never changed here, whatever the balance does: one above it is refused in words (`payProblem`).
  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={() => { entries.another(); onDone(); }} onFix={entries.another} newLabel="Done" />;
  const thisEntry = { save: send, formKey: key, onClear: () => { discard(); send.reset(); }, children: 'This is a new payment' };
  return (
    <>
    <SentEarlier {...thisEntry} changeNote={newDay} />
    {entries.offlineMode && <OfflineFormNote what="payment" />}
    {!send.isPending && !settled && <MaybeSaved sentKey={key} error={send.error} onClear={thisEntry.onClear}>{thisEntry.children}</MaybeSaved>}
    <PayFormView
      entry={thisEntry}
      sale={sale}
      today={today}
      form={form}
      full={full}
      bar={bar}
      todayOnly={todayOnly}
      busy={send.isPending}
      error={payFailureWords(send.error, full)}
      onChange={(next) => setDraft((d) => withChoices(d, form, next))}
      onSubmit={send.mutate}
      onCancel={() => {
        // Kept while a payment that was sent may be recorded: the same key then makes the next try safe (issue #1571).
        if (settled) discard();
        onDone();
      }}
    />
    </>
  );
}

/**
 * In the place of the payment form while the sale on the screen is the copy saved on this phone, on which nothing can be paid: Fix of a payment of it leads here
 * and opens nothing, and the payment stays in the list (issue #1829).
 */
export function PaymentsNotSaved({ saleId }: { saleId: string | undefined }) {
  const { me } = useStaff();
  const names = [payDraftOf(me.user_id, saleId, 'part'), payDraftOf(me.user_id, saleId, 'full')];
  const reach = useReachWords();
  return <PaymentNotSaved items={useNotSaved((name) => names.includes(name))} because={reach('It can be put right here once the phone is online and the sale is read again.')} />;
}

/**
 * Take a payment on a credit sale that still owes (retail.sale.create at the sale's branch): "Record payment" and the
 * "Mark as paid" shortcut (the old app's words, issue #830: the whole balance, today, in cash unless another way is picked). An imported sale shows a note instead (one short line when `compact`, as in a list row). Nothing shows for
 * anyone else. Only this screen keeps imported sales from being paid; the API does not check it yet.
 */
export function PaySaleAction({ sale: loaded, compact = false, read }: { sale: Sale; compact?: boolean; /** The read the sale came in: a kept payment sent since comes off it until it is read again. */ read: Read }) {
  const { me } = useStaff();
  const [part, whole] = [payDraftOf(me.user_id, loaded.id, 'part'), payDraftOf(me.user_id, loaded.id, 'full')];
  // Fix of a payment of this sale opens the form it was typed in, whether this page was open already or opens for it.
  const [chosen, setMode] = useState<'part' | 'full' | null | undefined>(() => (wasRestored(whole) ? 'full' : wasRestored(part) ? 'part' : undefined));
  useWhenRestored((name) => name === part || name === whole, (name) => setMode(name === whole ? 'full' : 'part'));
  // Payments of this sale kept on the phone and not sent yet (issue #1055, review of #1057) come off what it still owes here,
  // so a second payment kept offline is never more than the balance and refused once sent.
  // One that is being changed, here or in another tab, does not: it is not sent, and the page names it (issues #1741, #1829).
  const outbox = withoutChanged(useOutbox());
  const kept = keptOnSale(keptEntries(outbox), loaded.id);
  const off = keptOnSale(notInRead(outbox, read), loaded.id);
  const sale = off > 0 ? { ...loaded, balance_minor: Math.max(0, (loaded.balance_minor ?? 0) - off) } : loaded;
  const may = holdsAt(me, SALE_CREATE, sale.branch_id);
  // Worked out each time from what is on the phone and what is owed now, never kept from the tap on Fix (issue #1829).
  const formStands = may && takesPayment(sale);
  const ours = useNotSaved((name) => name === part || name === whole);
  const inTab = (way: 'part' | 'full') => { const name = way === 'full' ? whole : part; return ours.some((i) => i.entry?.fix?.draftName === name && formHas(i)); };
  // Undefined until a form was opened or closed here: then the one that holds a change in this tab.
  const held = inTab('full') ? 'full' : inTab('part') ? 'part' : null;
  const mode = !formStands ? null : chosen === undefined ? held : chosen;
  // It stays once open, so "Saved on this phone" takes its place after Save.
  useEffect(() => { if (chosen === undefined && mode !== null) setMode(mode); }, [chosen, mode]);
  const inForm = (i: OutboxItem) => mode !== null && formHas(i) && i.entry?.fix?.draftName === (mode === 'full' ? whole : part);
  const why = !may ? 'You cannot take payments on this sale.' : importedAndOwing(sale) ? 'This sale takes no payment here.'
    : owedMinor(loaded) === 0 ? 'This sale owes nothing more.' : owedMinor(sale) === 0 ? 'Another payment that waits on this phone covers what this sale owes.' : 'This sale takes no payment now.';
  const closed = (
    <PaymentNotSaved
      items={formStands ? ours.filter((i) => beingChanged(i) && !inForm(i)) : ours} typedIn={formStands ? [] : [part, whole]} because={formStands ? FORM_NOT_HERE : why}
    />
  );
  if (!may) return closed;
  const note = importedAndOwing(sale)
    ? <p className="hint" data-testid="imported-note">{compact ? IMPORTED_SHORT : IMPORTED_FULL}</p>
    : null;
  return (
    <div data-testid="pay-sale">
      {note}
      {kept > 0 && <p className="hint" data-testid="sale-payment-waiting"><Amounts>{money(kept)}</Amounts> paid on this sale is saved on this phone and not sent yet.</p>}
      {off > kept && <SentNotRead minor={off - kept} />}
      {closed}
      {takesPayment(sale) && mode === null && (
        <p className="cluster">
          <button type="button" className={compact ? 'btn-sm' : 'btn-primary'} onClick={() => setMode('part')}>Record payment</button>
          <button type="button" className={compact ? 'btn-sm' : undefined} onClick={() => setMode('full')}>Mark as paid</button>
        </p>
      )}
      {takesPayment(sale) && mode !== null && (
        // Each way of paying is a form of its own, with its own draft and key: Fix may open one while the other is there (issue #1829).
        <PayPanel key={mode} sale={sale} full={mode === 'full'} onDone={() => setMode(null)} />
      )}
    </div>
  );
}

/**
 * The delete question (issue #830, the old app's words): "Delete this sale? The stock goes back." with an optional reason and one clear
 * button. Underneath it is the void of FR-RET-04: the sale is kept, marked Deleted, and its stock and books go back.
 */
export function VoidFormView({ branchName, busy, error, onVoid, onCancel }: {
  branchName?: string;
  busy?: boolean;
  error?: unknown;
  onVoid: (reason: string) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState('');
  // ADR-148: with reasons off the server keeps its own "Voided" for an empty note, the word Controls groups every delete by.
  const asked = useChangeReasons();
  return (
    <form
      className="stack"
      aria-label="Delete this sale"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) onVoid(asked ? deleteReasonOf(reason) : reason.trim());
      }}
    >
      <p className="alert alert-warning" data-testid="void-sale-question">
        <strong>Delete this sale?</strong> The stock goes back{branchName ? ` to ${branchName}` : ''}.
      </p>
      <p className="hint" data-testid="void-sale-warning">
        The sale stays in your lists marked Deleted, and stops counting in your reports and in what the buyer owes.
      </p>
      <label htmlFor="void-sale-reason">Why? (optional)</label>
      <input id="void-sale-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      <Problem error={error} />
      <p className="cluster">
        <BusyButton type="submit" busy={busy === true}>Yes, delete it</BusyButton>
        <button type="button" /* busy-exempt: keep waits for the void */ className="btn-ghost" disabled={busy} onClick={onCancel}>Keep the sale</button>
      </p>
    </form>
  );
}

const ASKED_ON_SALE: Record<string, [you: string, somebody: string]> = {
  retail_sale_void: ['You asked to delete this sale.', 'Somebody asked to delete this sale.'],
  retail_sale_return: ['You asked to take goods back on this sale.', 'Somebody asked to take goods back on this sale.'],
  retail_sale_write_off: ['You asked to write off what is owed on this sale.', 'Somebody asked to write off what is owed on this sale.'],
};

/** What was asked for on a sale and waits for approval (issue #1850), for everybody who reads it; whoever asked may open their request. */
export function SaleWaits({ sale }: { sale: Sale }) {
  return (
    <>
      {(sale.waiting ?? []).map((w) => {
        const asked = ASKED_ON_SALE[w.action_type ?? ''];
        return asked && <WaitingForApproval key={w.approval_id} title="Waits for approval." what={asked[w.may_cancel ? 0 : 1]} see={w.may_cancel === true && (w.approval_id ?? false)} />;
      })}
    </>
  );
}

/**
 * Delete a completed sale, the old app's words for a void (retail.sale.void at the sale's branch, issue #830). A credit sale that has had a payment says why it cannot be deleted;
 * returns made against a sale are only known to the server, which refuses with sale_has_returns. Nothing shows for anyone else.
 */
export function VoidSaleAction({ sale, branchName }: { sale: Sale; branchName?: string }) {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  // Voided, or found already voided: the button stays away until the reloaded sale says Voided.
  const [voided, setVoided] = useState(false);
  // ADR-091: the void waits for an administrator; the sale stays as it is until then, and the button stays away.
  const [waiting, setWaiting] = useState<string | null>(null);
  const sending = useRef(false);
  const send = useMutation({
    mutationFn: (reason: string) => retail.voidSale(sale.id ?? '', reason),
    onSuccess: (outcome) => {
      if (isWaiting(outcome)) setWaiting(outcome.approval_id ?? '');
      else setVoided(true);
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    onError: (error) => {
      // A void that already went through (a lost answer, a second person) is done, not an error.
      if (error instanceof RetailError && error.code === 'sale_voided') {
        setVoided(true);
        setOpen(false);
      }
      if (error instanceof RetailError && ['sale_voided', 'sale_has_payments', 'sale_has_returns'].includes(error.code ?? '')) void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    onSettled: () => { sending.current = false; },
    meta: { success: (outcome: object) => (isWaiting(outcome) ? null : `${sale.sale_no ? `Sale ${sale.sale_no}` : 'Sale'} deleted, stock put back`), what: `The deletion of ${sale.sale_no ? `sale ${sale.sale_no}` : 'the sale'}`, doneCode: 'sale_voided' },
  });
  if (waiting !== null) return <WaitingForApproval what="Deleting this sale waits for an administrator." see={waiting || true} />;
  // Asked for before this page was opened: its top says so (SaleWaits), and the button stays away as long (issue #1850).
  if ((sale.waiting ?? []).some((w) => w.action_type === 'retail_sale_void')) return <p className="hint">Deleting this sale waits for approval.</p>;
  if (sale.status !== 'completed' || voided || !holdsAt(me, SALE_VOID, sale.branch_id)) return null;
  const blocked = voidBlocked(sale);
  if (blocked) return <p className="hint" data-testid="void-blocked">{blocked}</p>;
  if (!open) return <OnlineOnly what="Deleting a sale"><p><button type="button" className="btn-sm btn-danger" onClick={() => { send.reset(); setOpen(true); }}>Delete this sale</button></p></OnlineOnly>;
  return <VoidFormView branchName={branchName} busy={send.isPending} error={send.error} onVoid={(reason) => {
    if (sending.current) return;
    sending.current = true;
    send.mutate(reason);
  }} onCancel={() => setOpen(false)} />;
}

/** The write-off form: why (a note while the business asks for no reasons, issue #1865, ADR-148), what will happen in plain words, and one clear button. */
export function WriteOffFormView({ owed, fee, reason, busy, error, onReason, onWriteOff, onCancel }: {
  owed: number;
  /** The part of owed that is a delivery fee left on the account (issue #385). */
  fee?: number;
  reason: string;
  busy?: boolean;
  error?: unknown;
  onReason: (reason: string) => void;
  onWriteOff: (reason: string) => void;
  onCancel: () => void;
}) {
  const asked = useChangeReasons();
  const ready = reasonToSend(asked, reason, MIN_REASON);
  return (
    <form
      className="stack"
      aria-label="Write off this debt"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready !== null && !busy) onWriteOff(ready);
      }}
    >
      <ReasonField id="write-off-reason" label={`Why will this buyer not pay? (at least ${MIN_REASON} characters)`} value={reason} onChange={onReason} asked={asked} />
      <p className="hint" data-testid="write-off-warning"><Amounts>{writeOffWarning(owed, fee)}</Amounts></p>
      <p className="hint" data-testid="write-off-checker">{WRITE_OFF_CHECKER}</p>
      <Problem error={error} />
      <p className="cluster">
        <BusyButton type="submit" busy={busy === true} disabled={ready === null}>Write off</BusyButton>
        <button type="button" /* busy-exempt: keep waits for the write-off */ className="btn-ghost" disabled={busy} onClick={onCancel}>Keep the debt</button>
      </p>
    </form>
  );
}

/**
 * Write off the unpaid part of a credit sale that the buyer will never pay (retail.credit.manage at the sale's branch). Offered only on a
 * live credit sale made on the system that still owes; nothing shows for anyone else. Above the business's approval limit the write-off
 * waits for a second administrator, and the screen says so. The sale is never deleted.
 */
export function WriteOffSaleAction({ sale }: { sale: Sale }) {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // A write-off waiting for a second administrator: the button stays away, so the same debt is not asked for twice.
  const [pending, setPending] = useState(false);
  const saleId = sale.id ?? '';
  const { key, draft, setDraft, discard } = usePersistedDraft<{ reason: string }>(`sale-write-off:${me.user_id ?? ''}:${saleId}`, { reason: '' });
  const sending = useRef(false);
  // success-screen: the write off words replace the form; one sent for approval says so there and raises no toast
  const send = useMutation({
    mutationFn: (reason: string) => retail.writeOffSale(saleId, reason, key),
    meta: { success: (outcome: { executed?: boolean }) => (outcome?.executed === true ? 'Debt written off' : null), what: `The write off of ${sale.sale_no ? `sale ${sale.sale_no}` : 'the debt'}`, key },
    onSuccess: (outcome) => {
      discard();
      setOpen(false);
      setMessage(writeOffWords(outcome));
      if (outcome.executed !== true) setPending(true);
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    onError: (error) => {
      if (writeOffAlreadyPending(error)) {
        setOpen(false);
        setPending(true);
      }
      if (!mayForget(error, key) || writeOffMovedOn(error)) void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    onSettled: () => { sending.current = false; },
  });
  if (!holdsAt(me, CREDIT_WRITE_OFF, sale.branch_id)) return null;
  if (message) return <Success>{message}</Success>;
  if (pending) return <p className="hint" data-testid="write-off-pending">{WRITE_OFF_PENDING}</p>;
  if (!canWriteOff(sale)) return null;
  if (!open) return <OnlineOnly what="Writing off a debt"><p><button type="button" className="btn-sm" onClick={() => { send.reset(); setOpen(true); }}>Write off</button></p></OnlineOnly>;
  const settled = mayForget(send.error, key);
  return (
    <>
    <SentEarlier formKey={key} />
    {!send.isPending && !settled && <MaybeSaved sentKey={key} error={send.error} onClear={() => { discard(); send.reset(); }} />}
    <WriteOffFormView
      owed={writeOffAmount(sale)}
      fee={sale.delivery_fee_owed_minor ?? 0}
      reason={draft.reason}
      busy={send.isPending}
      error={writeOffFailureWords(send.error)}
      onReason={(reason) => setDraft({ reason })}
      onWriteOff={(reason) => {
        if (sending.current) return;
        sending.current = true;
        send.mutate(reason);
      }}
      onCancel={() => { if (settled) discard(); setOpen(false); }}
    />
    </>
  );
}
