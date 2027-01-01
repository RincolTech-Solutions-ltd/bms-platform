import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { createLazyRoute, getRouteApi, useRouterState } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { RETAIL_CURRENCY, retail, type AccountPayment as SavedPayment, type OpenSale, type Sale } from '../../../api/retail';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { EmptyChoice } from '../../../app/ui/EmptyChoice';
import { EmptyState } from '../../../app/ui/EmptyState';
import { KeyFigure, KeyFigureRow } from '../../../app/ui/KeyFigure';
import { Card, RowList } from '../../../app/ui/ListRow';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { PageTitle } from '../../../app/ui/PageFrame';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { DRILL_EVENT, useAddressRecord } from '../../../app/back';
import { branchLabel } from '../../../auth/branch';
import { Amounts } from '../../../components/Amounts';
import { parseMinor } from '../../../components/money';
import { SkeletonList } from '../../../components/states';
import { formHas, newDayWords, newTimeWords, useChanging, useWhenLeft } from '../../../offline/being-changed';
import { KeptOnPhone, OfflineFormNote, SentNotRead, isKept, mayForget, useEntrySave, useKeptShown } from '../../../offline/keep-entry';
import { keptWords } from '../../../offline/entries';
import { keptEntries, notInRead, type Read } from '../../../offline/kept-money';
import { FORM_NOT_HERE, PaymentNotSaved, useNotSaved, withoutChanged } from '../../../offline/not-saved';
import { beingChanged } from '../../../offline/outbox';
import { useOffline, useOutbox } from '../../../offline/offline-context';
import { NothingSaved, nothingSaved, shownError, useReportOffline } from '../../../offline/saved-report';
import { useOnTime } from '../../../app/ui/useOnTime';
import { useStaff } from '../context';
import { Covers, useSaysCovers } from '../covers';
import { asOf } from '../covers-words';
import { allPlaces } from '../page-scope';
import { RetailRefused } from '../switched-off';
import {
  BLANK_PAYMENT, allocatableMinor, buildPaymentRequest, oldestFirst, payableSales, paymentFormOf, paymentMovedOn, paymentProblem, settledPayment, sharedOtherwise, splitCountsWhenPaid, type ManualRow,
  type PaymentDraft, type PaymentForm, saleToFix,
} from './account-state';
import { useLeave, useLeftBox } from './cash-ui';
import { bothForms } from '../../../app/ui/save-press';
import { daysTo, dueWords } from './credit-buyers-state';
import { MaybeSaved, SaveButton, SentEarlier, type EntryOf } from './clear-form';
import { draftInProgress, usePersistedDraft, useWhenRestored, withChoices } from './idempotency';
import { keptForCustomer, keptOnSale, lessKept } from './kept-payments';
import { showDate } from './maths';
import { PaymentFields } from './payment-fields';
import { ALL_SELLERS, BACKDATE, SALE_CREATE, branchesWhere, canOpenAccount, canTakePayments, holds, holdsAt, reachesAt, sellingBranches } from './permissions';
import { PayPanel, payDraftOf } from './sale-actions';
import { keyReused, payFailureWords, takesPayment } from './sale-actions-state';
import { SaleRow } from './sale-row';
import { useSales } from './sales-data';
import { ScreenLink } from './screen-link';
import { Problem, buttonAmount, money, useBranchName } from './ui';
import { useFromTheTop } from '../../../app/ui/kept-place';
import { NO_BOX, useLateWords, useTypedBox } from '../../../app/ui/late-words';

// Record payment from a customer (issue #1510, ADR-232): the one page that takes money from a customer who owes, opened from their row in
// Customers who owe, from Collect credit, from Credit sales and from their account, so nobody looks for the sale first. What the money
// pays is the server's rule, never one made here: with customer accounts on, the oldest sales first or the ones chosen (ADR-033); without
// them the server takes a payment on one sale, so the person says which.

type AccountAllocation = NonNullable<SavedPayment['allocations']>[number];

const CREDIT_SALES = '/staff/retail/credit-sales';

export const blankPayment = (branchId: string, today: string): PaymentForm => paymentFormOf(BLANK_PAYMENT, branchId, today);

/** What is owed and cannot be paid here, each part with why. */
export interface NotHere {
  /** On sales brought in from the old records: never posted, so no payment is recorded on them yet. */
  imported: number;
  /** On sales of a shop where this person may not take payments. */
  elsewhere: number;
}

export function NotHereNote({ imported, elsewhere }: NotHere) {
  return (
    <>
      {imported > 0 && <p className="hint" data-testid="pay-imported"><Amounts>{money(imported)}</Amounts> is on sales brought in from the old records. Ask your accountant to record a payment on those.</p>}
      {elsewhere > 0 && <p className="hint" data-testid="pay-elsewhere"><Amounts>{money(elsewhere)}</Amounts> is on sales of a shop where you may not take payments.</p>}
    </>
  );
}

/**
 * Payment on account: money from the buyer that is not tied to one sale. Oldest sale first unless the cashier chooses the
 * sales; the form shows where the money would go before anything is saved. Imported sales are not offered (they were
 * never posted to the ledger and are paid on their own).
 */
export function PaymentPanel({ form, open, branches, today, busy, error, entry, shopOf, onChange, onSubmit }: {
  form: PaymentForm;
  open: readonly OpenSale[];
  branches: { id?: string; name?: string; code?: string }[];
  today: string;
  busy?: boolean;
  error?: unknown;
  /** What the outbox may hold of it (issue #1734). */
  entry?: EntryOf;
  /** Names the shop of a sale, where the customer owes in more than one. */
  shopOf?: (branchId: string | undefined) => string;
  onChange: (form: PaymentForm) => void;
  onSubmit: () => void;
}) {
  const payable = payableSales(open);
  const todayOnly = splitCountsWhenPaid(form, open);
  const shown = settledPayment(form, open, today);
  const problem = paymentProblem(shown, open, today);
  const typed = useTypedBox();
  // The branch and the date are chosen, not typed: with a right amount typed the words would be the same (issue #1795).
  const chosen = problem !== null && problem === paymentProblem({ ...shown, amount: '1', manual: false }, open, today);
  // What is wrong with the amounts against the sales, and nothing before them, is said once one of their boxes was left, or on Save.
  const inSales = form.manual && problem !== null && !chosen && (parseMinor(form.amount, RETAIL_CURRENCY) ?? 0) > 0;
  const salesBox = useLeftBox(form.rows.some((r) => r.text.trim() !== ''));
  const fix = inSales ? saleToFix(shown, open) : undefined;
  const said = useLateWords(typed, form.amount.trim() === '' || (inSales && !salesBox.left) ? null : problem, chosen ? NO_BOX : /^(pay-amount$|alloc-)/);
  const preview = !form.manual && problem === null ? oldestFirst(open, buildPaymentRequest(shown).amount_minor, shown.paidOn).parts : [];
  const rowOf = (saleId: string): ManualRow => form.rows.find((r) => r.saleId === saleId) ?? { saleId, text: '' };
  const setRow = (saleId: string, text: string) =>
    onChange({ ...form, rows: [...form.rows.filter((r) => r.saleId !== saleId), { saleId, text }] });
  const shops = new Set(payable.map((s) => s.branch_id));
  const at = (saleId: string) => (shopOf && shops.size > 1 ? `, ${shopOf(open.find((s) => s.sale_id === saleId)?.branch_id)}` : '');
  const save = <BusyButton busy={busy ?? false} type="submit" className="rt-primary" notReady={problem !== null}><ActionWords amount={buttonAmount(parseMinor(form.amount, RETAIL_CURRENCY))}>Save payment</ActionWords></BusyButton>;
  return (
    <form className="stack" aria-label="Record a payment" data-tour="customer-pay-form" {...typed.on} {...bothForms(typed.on, salesBox.form)} onSubmit={(e) => { e.preventDefault(); if (!problem && !busy) onSubmit(); }}>
      <p className="hint">Up to <Amounts>{money(allocatableMinor(open))}</Amounts> can be paid here.</p>
      {branches.length === 0 ? (
        <EmptyChoice id="pay-branch" label="Branch that received the money" text="No branch where you may take payments." ask="Ask the owner to give you a branch first." />
      ) : (
        <>
          <label htmlFor="pay-branch">Branch that received the money</label>
          <select id="pay-branch" value={form.branchId} onChange={(e) => onChange({ ...form, branchId: e.target.value })}>
            <option value="">Choose a branch</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{branchLabel(b)}</option>)}
          </select>
        </>
      )}
      <PaymentFields id="pay" value={shown} today={today} todayOnly={todayOnly} noteId="account-pay-today-only" onChange={(change) => onChange({ ...form, ...change })} />
      <label className="check">
        <input type="checkbox" style={{ width: 'auto', minHeight: 24, marginRight: 8 }} checked={form.manual} onChange={(e) => { salesBox.setLeft(false); onChange({ ...form, manual: e.target.checked, rows: [] }); }} />
        Choose which sales it pays
      </label>
      {!form.manual && preview.length > 0 && (
        <div data-testid="pay-preview">
          <p className="hint">The oldest sales are paid first:</p>
          <ul>
            {preview.map((p) => <li key={p.saleId}>{p.saleNo}{at(p.saleId)}: <Amounts>{money(p.amountMinor)}</Amounts></li>)}
          </ul>
        </div>
      )}
      {form.manual && (
        <div className="stack" data-testid="pay-manual">
          {payable.map((s) => (
            <div key={s.sale_id}>
              <label htmlFor={`alloc-${s.sale_id}`}><span>{s.sale_no}{at(s.sale_id ?? '')}, {showDate(s.sale_date)}, owes <Amounts>{money(s.balance_minor ?? 0)}</Amounts></span></label>
              <MoneyAmountInput id={`alloc-${s.sale_id}`} value={rowOf(s.sale_id ?? '').text} onChange={(v) => setRow(s.sale_id ?? '', v)} {...salesBox.box} data-needed={fix === s.sale_id || undefined} />
            </div>
          ))}
        </div>
      )}
      {said && <p role="alert" className="rt-flag"><Amounts>{said}</Amounts></p>}
      <Problem error={error} />
      <ActionBar>
        {entry ? <SaveButton {...entry} button={save} /> : save}
      </ActionBar>
    </form>
  );
}

/** The server shared the money over other sales than the ones shown, or not in the way shown: said before the person leaves. */
function SharedOtherwise({ parts, shopOf, onDone }: { parts: readonly AccountAllocation[]; shopOf: (branchId: string | undefined) => string; onDone: () => void }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <section className="stack" aria-label="Which sales were paid" data-testid="paid-otherwise">
      <h2 ref={title} tabIndex={-1}>The payment is saved</h2>
      <p>The money paid these sales:</p>
      <ul>
        {parts.map((p) => <li key={p.sale_id}>{p.sale_no}, {shopOf(p.branch_id)}: <Amounts>{money(p.amount_minor ?? 0)}</Amounts></li>)}
      </ul>
      <ActionBar><button type="button" className="rt-primary" onClick={onDone}>Done</button></ActionBar>
    </section>
  );
}

/** With customer accounts on: the payment on account, over the sales of every shop where the person may take payments, as the server shares it. */
function AccountPayment({ customerId, name, open, read, nothing, onKept, onDone }: { customerId: string; name?: string; open: readonly OpenSale[]; /** The read `open` came with. */ read: Read; /** What to say when no sale can be paid here. */ nothing: string; onKept: (shown: boolean) => void; onDone: () => void }) {
  const { me, branch } = useStaff();
  const queryClient = useQueryClient();
  const shopOf = useBranchName();
  // Read here, not handed on: the page may have been opened yesterday (review of #1534).
  const today = useBusinessToday();
  const branches = sellingBranches(branchesWhere(me, SALE_CREATE), undefined);
  const first = branches.find((b) => b.id === branch)?.id ?? (branches.length === 1 ? branches[0]?.id : undefined) ?? '';
  const draftOf = `account-payment:${me.user_id ?? ''}:${customerId}`;
  // A form only looked at holds nothing the person chose, so it opens as new (one kept by an older app holds its day and shop).
  const { key, draft, setDraft, discard, name: draftName } = usePersistedDraft<PaymentDraft>(draftOf, BLANK_PAYMENT, (saved) => (draftInProgress(draftOf) ? saved : BLANK_PAYMENT));
  const form = paymentFormOf(draft, first, today);
  // Issue #1055 (ADR-152): offline, or when the network drops, the payment is kept on the phone and keeps the day it was taken.
  const entries = useEntrySave();
  useWhenLeft(draftOf, entries.showKept);
  useKeptShown(entries.kept !== null, onKept);
  // One that is being changed, here or in another tab, does not count: it is not sent, and the page names it (issue #1829).
  const outbox = withoutChanged(useOutbox());
  const mine = lessKept(open.filter((s) => reachesAt(me, SALE_CREATE, s.branch_id)), notInRead(outbox, read), customerId);
  const formStands = payableSales(mine).length > 0;
  const ours = useNotSaved((of) => of === draftOf);
  const changing = useChanging(key);
  const todayOnly = splitCountsWhenPaid(form, mine);
  const newDay = newDayWords(changing, todayOnly, today, holdsAt(me, BACKDATE, changing?.branchId)) ?? newTimeWords(changing, todayOnly ? today : form.paidOn, today);
  const [otherwise, setOtherwise] = useState<readonly AccountAllocation[] | null>(null);
  useFromTheTop(otherwise ?? entries.kept);
  useWhenRestored(draftOf, () => setOtherwise(null));
  // A second press before the first request has started must not send a second one: the ref answers at once, the mutation state a render later.
  const sending = useRef(false);
  // Which sales the page said it pays, as it was pressed: the page may read them again before the answer comes.
  const shown = useRef<ReturnType<typeof oldestFirst>['parts']>([]);
  const what = `The payment of ${name ?? 'the customer'}`;
  const pay = useOnTime(useMutation({
    // Until the server refuses for certain, a second try sends the same day and shop, also ones nobody chose.
    onMutate: () => setDraft((d) => ({ ...d, tried: { paidOn: form.paidOn, branchId: form.branchId } })),
    mutationFn: (taken: PaymentForm) => {
      const body = buildPaymentRequest(taken);
      shown.current = oldestFirst(mine, body.amount_minor, taken.paidOn).parts;
      return entries.save(
        {
          kind: 'account-payment', path: `/api/v1/retail/customers/${customerId}/payments`, body: { ...body }, key, branchId: body.branch_id ?? '',
          detail: name, amountMinor: body.amount_minor, fix: { to: `${CREDIT_SALES}/pay/${customerId}`, draftName, draft: taken },
        },
        () => retail.payOnAccount(customerId, body, key),
      );
    },
    onSuccess: (r, taken) => {
      const moved = !isKept(r) && !taken.manual && sharedOtherwise(shown.current, r.allocations);
      const replaced = entries.replaced();
      if (!replaced) discard();
      if (isKept(r)) return;
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (replaced) return;
      if (moved) setOtherwise(r.allocations ?? []);
      else onDone();
    },
    onError: (error) => {
      const settled = mayForget(error, key);
      if (settled) setDraft((d) => ({ ...d, tried: undefined }));
      // It may be recorded: the sales are read again, so what they say is owed is what the server holds.
      if (!settled || paymentMovedOn(error) || keyReused(error)) void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (keyReused(error) && !entries.replaced()) discard();
    },
    onSettled: () => { sending.current = false; },
    meta: {
      success: (r: { receipt_no?: string; amount_minor?: number }) =>
        isKept(r) ? keptWords(r.kept) : `${r.amount_minor !== undefined ? `Payment of ${money(r.amount_minor)}` : 'Payment'} saved${r.receipt_no ? `, receipt ${r.receipt_no}` : ''}`,
      what, key
    },
  }), {
    what,
    go: (pay) => {
      if (sending.current) return;
      sending.current = true;
      pay.mutate(settledPayment(form, mine, today));
    },
    blocked: () => paymentProblem(settledPayment(form, mine, today), mine, today) !== null,
  });
  if (otherwise) return <SharedOtherwise parts={otherwise} shopOf={shopOf} onDone={onDone} />;
  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={entries.another} newLabel="Take another payment" onDone={onDone} />;
  if (!formStands) {
    const covered = payableSales(open.filter((s) => reachesAt(me, SALE_CREATE, s.branch_id))).length > 0;
    return (
      <>
        <PaymentNotSaved items={ours} typedIn={[draftOf]} because={open.length === 0 ? 'This customer owes nothing more.' : covered ? 'Another payment that waits on this phone covers what they owe.' : nothing} />
        <EmptyState text={nothing} />
      </>
    );
  }
  const thisEntry = { save: pay, formKey: key, onClear: () => { discard(); pay.reset(); }, children: 'This is a new payment' };
  return (
    <>
      <PaymentNotSaved items={ours.filter((i) => beingChanged(i) && !i.fixing?.includes(key))} because={FORM_NOT_HERE} />
      <SentEarlier {...thisEntry} changeNote={newDay} />
      {entries.offlineMode && <OfflineFormNote what="payment" />}
      {!pay.isPending && (draft.tried !== undefined || !mayForget(pay.error, key)) && (
        <MaybeSaved sentKey={key} error={pay.error} onClear={thisEntry.onClear}>{thisEntry.children}</MaybeSaved>
      )}
      <PaymentPanel
        entry={thisEntry} form={form} open={mine} branches={branches} today={today} busy={pay.isPending} error={payFailureWords(pay.error, false)} shopOf={shopOf}
        onChange={(next) => setDraft((d) => withChoices(d, form, next))}
        onSubmit={pay.mutate}
      />
    </>
  );
}

/** Without customer accounts the server takes a payment on one sale: the person taps the sale, the oldest first. A lone one is open at once. */
function SalePayment({ customerId, sales, read, nothing, onKept, onDone }: {
  customerId: string;
  sales: readonly Sale[];
  /** The read the sales came with. */
  read: Read;
  nothing: string;
  onKept: (shown: boolean) => void;
  onDone: () => void;
}) {
  const { me } = useStaff();
  const nameOf = useBranchName();
  const today = useBusinessToday();
  // One that is put right here does not come off what its sale owes (issue #1741).
  const outbox = withoutChanged(useOutbox());
  const counted = notInRead(outbox, read);
  // What the server answered a sale still owes, until the sales are read again: a sale just paid is never offered at its old balance.
  const [answered, setAnswered] = useState<Record<string, { left: number; readAt: number; counted: readonly string[] }>>({});
  const sentBefore = useRef<Record<string, readonly string[]>>({});
  const owes = (s: Sale) => {
    const after = answered[s.id ?? ''];
    if (after?.readAt !== read.dataUpdatedAt) return (s.balance_minor ?? 0) - keptOnSale(counted, s.id);
    // Kept payments sent before that payment left are in its answer already. One sent while it was on its way may not be, so it comes off
    // until the sales are read again: too little is offered for a moment, never too much.
    return Math.min(after.left, s.balance_minor ?? 0) - keptOnSale(counted.filter((i) => !after.counted.includes(i.id)), s.id);
  };
  const payable = [...sales]
    .sort((a, b) => (a.sale_date ?? '').localeCompare(b.sale_date ?? '') || (a.created_at ?? '').localeCompare(b.created_at ?? ''))
    .map((s) => ({ ...s, balance_minor: Math.max(0, owes(s)) }))
    .filter((s) => takesPayment(s) && holdsAt(me, SALE_CREATE, s.branch_id));
  // A sale tapped is a step of its own, so Back on a phone returns to the list. The only sale is open as the page opens; after a payment
  // the next one is never opened by itself, or a hurried second press would pay it.
  const [tapped, open, close] = useAddressRecord('sale');
  // A link that changes only the sale goes through the router, which the hook above does not hear (issue #1568).
  const linked = useRouterState({ select: (s) => (s.resolvedLocation?.search as { sale?: unknown } | undefined)?.sale });
  useEffect(() => { window.dispatchEvent(new Event(DRILL_EVENT)); }, [linked]);
  const [lone, setLone] = useState<string | null>(() => (payable.length === 1 ? payable[0]?.id ?? null : null));
  const chosen = tapped ?? lone;
  const found = payable.find((s) => s.id === chosen);
  // Payments of these sales that were refused, or are being changed (issue #1829).
  const formsOf = (id: string | undefined | null) => (id ? [payDraftOf(me.user_id, id, 'part'), payDraftOf(me.user_id, id, 'full')] : []);
  const ours = useNotSaved((name) => [chosen, ...sales.map((s) => s.id)].some((id) => formsOf(id).includes(name)));
  const ofChosen = ours.filter((i) => formsOf(chosen).includes(i.entry?.fix?.draftName ?? ''));
  // Its whole balance waits on the phone or was just sent: no longer one to pay, but what was kept is still shown in its place.
  const last = useRef<Sale | undefined>(undefined);
  if (found) last.current = found;
  const onPhone = outbox.items.filter((i) => i.state !== 'failed' && i.state !== 'discarded');
  const sale = found ?? (chosen !== null && last.current?.id === chosen && keptOnSale(onPhone, chosen) > 0 ? { ...last.current, balance_minor: 0 } : undefined);
  // The list and the form take each other's place, so the focus goes with them.
  const place = useRef<HTMLElement | null>(null);
  const at = sale?.id ?? null;
  const was = useRef(at);
  useEffect(() => {
    if (was.current === at) return;
    was.current = at;
    place.current?.focus();
  }, [at]);
  const shops = new Set(payable.map((s) => s.branch_id));
  if (sale) {
    const others = payable.some((s) => s.id !== sale.id);
    // Back to the sale that opened with the page is back to the same form, so that one is left at once.
    const back = () => {
      if (tapped !== null && tapped !== lone) return close();
      if (!others) return onDone();
      setLone(null);
      if (tapped !== null) close();
    };
    return (
      <>
        <p ref={(el) => { place.current = el; }} tabIndex={-1} data-testid="paying-sale">For {sale.sale_no ? `sale ${sale.sale_no}` : 'the sale'} of {showDate(sale.sale_date)}, {nameOf(sale.branch_id)}.</p>
        <PaymentNotSaved items={ofChosen.filter((i) => beingChanged(i) && !(formHas(i) && i.entry?.fix?.draftName === payDraftOf(me.user_id, sale.id, 'part')))} because={FORM_NOT_HERE} />
        <PayPanel
          key={sale.id} sale={sale} full={false} bar
          page={{ to: `${CREDIT_SALES}/pay/${customerId}`, search: { sale: sale.id ?? '' } }}
          onDone={back}
          onKept={onKept}
          onFirstTry={() => { sentBefore.current[sale.id ?? ''] = outbox.items.filter((i) => i.state === 'sent').map((i) => i.id); }}
          onPaid={(left) => {
            if (left !== undefined) setAnswered((a) => ({ ...a, [sale.id ?? '']: { left, readAt: read.dataUpdatedAt, counted: sentBefore.current[sale.id ?? ''] ?? [] } }));
          }}
        />
      </>
    );
  }
  // Something was typed for a sale that is not one to pay any more.
  const covered = (sales.find((s) => s.id === chosen)?.balance_minor ?? 0) > 0;
  const gone = (
    <>
      {chosen !== null && <PaymentNotSaved items={ofChosen} typedIn={[payDraftOf(me.user_id, chosen, 'part')]} because={covered ? 'That sale takes no more payment now.' : 'That sale owes nothing more.'} />}
      <PaymentNotSaved items={ours.filter((i) => beingChanged(i) && !ofChosen.includes(i))} because={FORM_NOT_HERE} />
    </>
  );
  if (payable.length === 0) return <>{gone}<EmptyState text={nothing} /></>;
  return (
    <section ref={(el) => { place.current = el; }} tabIndex={-1} aria-label="The sales they owe on" data-tour="customer-pay-form">
      {gone}
      <Card title="Which sale is it for?">
        <RowList label="Which sale is it for?">
          {payable.map((s) => (
            <SaleRow key={s.id} sale={s} today={today} onOpen={open} dated buyer={false} branchOf={shops.size > 1 ? nameOf : undefined} amount={s.balance_minor} due={dueWords(s.due_date ? daysTo(s.due_date, today) : undefined)} />
          ))}
        </RowList>
      </Card>
    </section>
  );
}

/**
 * The page was opened on figures from before something was saved, a payment perhaps, and the read that knows of it has not come. Only as
 * the page opens: a read that starts while a form is on screen never takes the form away.
 */
function useOpenedTooSoon(queryKey: QueryKey, read: { isFetching: boolean; dataUpdatedAt: number }): boolean {
  const client = useQueryClient();
  const [from] = useState(() => {
    const at = client.getQueryState(queryKey);
    return at?.isInvalidated ? at.dataUpdateCount : null;
  });
  // Read so that the page is drawn again when the answer comes, also one with the same figures.
  void read.isFetching;
  void read.dataUpdatedAt;
  return from !== null && client.getQueryState(queryKey)?.dataUpdateCount === from;
}

export function CustomerPaymentScreen({ customerId }: { customerId: string }) {
  const { me } = useStaff();
  const offline = useReportOffline();
  const outbox = useOutbox();
  const leave = useLeave(CREDIT_SALES);
  const allowed = canTakePayments(me);
  const accounts = canOpenAccount(me);
  // Fix of a payment on account leads here. There is no form for it while what they owe is not read, or when customer accounts were switched off since (issue #1829).
  const onAccount = useNotSaved((name) => name === `account-payment:${me.user_id ?? ''}:${customerId}`);
  // So does Fix of a payment on one sale that was taken on this page (issue #1844).
  const onSales = useNotSaved((_, item) => item.entry?.kind === 'sale-payment' && item.entry.fix?.to === `${CREDIT_SALES}/pay/${customerId}`);
  const offlineCopy = useOffline()?.catalogue?.customers;
  const balance = useQuery({ queryKey: ['retail', 'account-balance', customerId], queryFn: () => retail.customerBalance(customerId), enabled: allowed });
  const account = useQuery({ queryKey: ['retail', 'account', customerId], queryFn: () => retail.customerAccount(customerId), enabled: allowed && accounts });
  const owingSales = { customerId, paymentMethod: 'credit', status: 'completed', owing: 'open' } as const;
  // Each sale as a sale: the server's own list of what this customer still owes, read whole before one is chosen.
  const { query: sales, items } = useSales(owingSales, allowed && !accounts);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = sales;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  const balanceOld = useOpenedTooSoon(['retail', 'account-balance', customerId], balance);
  const salesOld = useOpenedTooSoon(['retail', 'sales', owingSales], sales);
  // With no network there is no later read to wait for: the last loaded figures stand, the page says that they may be too high, and the
  // server checks the payment when it is sent. "Saved on this phone" stays until Done is pressed, also when the network is back.
  const old = balanceOld || (!accounts && salesOld);
  const [keptShown, setKeptShown] = useState(false);
  const wait = !offline && old && !keptShown;
  useSaysCovers(account.data?.covers);
  if (!allowed) return <RetailRefused title="Record payment" screen="creditSales" may={canTakePayments} />;

  const reads = accounts ? [balance, account] : [balance, sales];
  const listed = accounts || (sales.data !== undefined && !sales.isPlaceholderData && !hasNextPage);
  const ready = !wait && balance.data && listed && (!accounts || account.data);
  const failed = shownError({ data: undefined, error: balance.error ?? (accounts ? account.error : sales.error) });
  const open = balance.data?.open_sales ?? [];
  // The sales of a customer on the list do not name them. What was read before the server said it here finds them in the phone's own list.
  const name = account.data?.name ?? balance.data?.customer_name ?? offlineCopy?.find((c) => c.id === customerId)?.name ?? items.find((s) => s.buyer_name)?.buyer_name;
  const fees = balance.data?.delivery_fees_owed_minor ?? 0;
  const ids = open.map((s) => s.sale_id);
  const kept = keptForCustomer(keptEntries(outbox), customerId, ids);
  const sent = keptForCustomer(notInRead(outbox, balance), customerId, ids) - kept;
  // The server says a sale is imported on the account's list only while customer accounts are on, else on the sale itself.
  const imported = new Set([...open.filter((s) => s.historical).map((s) => s.sale_id), ...items.filter((s) => s.historical).map((s) => s.id)]);
  const sum = (of: readonly OpenSale[]) => of.reduce((total, s) => total + (s.balance_minor ?? 0), 0);
  const reaches = (s: OpenSale) => (accounts ? reachesAt : holdsAt)(me, SALE_CREATE, s.branch_id);
  const covers = account.data?.covers ? <Covers of={account.data.covers} days={asOf(account.data.as_of)} /> : <Covers place={allPlaces(me, 'retail.sale.read')} />;
  const notHere = { imported: sum(open.filter((s) => imported.has(s.sale_id))), elsewhere: sum(open.filter((s) => !imported.has(s.sale_id) && !reaches(s))) };
  const nothing = notHere.imported + notHere.elsewhere > 0 ? 'None of it can be paid here.' : 'Nothing is left to pay here.';
  return (
    <main className="rt">
      <PageTitle title="Record payment" />
      {!ready ? (
        <>
          {(failed || reads.some((r) => nothingSaved(r, offline))) && <PaymentNotSaved items={[...onAccount, ...onSales]} because="It can be put right here once what they owe is read again." />}
          {reads.some((r) => nothingSaved(r, offline)) ? <NothingSaved />
            : failed ? <Problem error={failed} retry={() => reads.forEach((r) => void r.refetch())} />
              : <SkeletonList label="Loading what they owe" />}
        </>
      ) : (
        <>
          <KeyFigure tour="customer-pay-owed" label={`${name ?? 'This customer'} owes`} covers={covers} value={money((balance.data?.balance_minor ?? 0) + fees)} note={holds(me, ALL_SELLERS) ? undefined : 'Sales other people made count too'}>
            {fees > 0 && <KeyFigureRow label="Of it, delivery fees, paid on the order" value={money(fees)} />}
          </KeyFigure>
          {(balance.data?.delivery_fees ?? []).map((f) => <ScreenLink key={f.order_id} screen="orders" to={`/staff/retail/orders/${f.order_id ?? ''}`}>{`Order ${f.order_no ?? ''}`}</ScreenLink>)}
          <NotHereNote {...notHere} />
          {kept > 0 && <p className="hint" data-testid="payments-waiting"><Amounts>{money(kept)}</Amounts> from this customer is saved on this phone and not sent yet. What they owe above is as last loaded.</p>}
          {sent > 0 && <SentNotRead minor={sent} />}
          {offline && old && <p className="hint" data-testid="saved-since">These figures were loaded earlier. They may owe less now, so check before you take more.</p>}
          {accounts
            ? <><PaymentNotSaved items={onSales} because="Payments are taken on the customer's account now. Enter it again here." /><AccountPayment key={customerId} customerId={customerId} name={name} open={open} read={balance} nothing={nothing} onKept={setKeptShown} onDone={leave} /></>
            : <><PaymentNotSaved items={onAccount} because="Payments are taken on one sale at a time now. Enter it again on its sale." /><SalePayment key={customerId} customerId={customerId} sales={items} read={sales} nothing={nothing} onKept={setKeptShown} onDone={leave} /></>}
        </>
      )}
    </main>
  );
}

const route = getRouteApi('/staff/retail/credit-sales/pay/$customerId');

export function CustomerPaymentPage() {
  const { customerId } = route.useParams();
  return <CustomerPaymentScreen key={customerId} customerId={customerId} />;
}

export const Route = createLazyRoute('/staff/retail/credit-sales/pay/$customerId')({ component: CustomerPaymentPage });
