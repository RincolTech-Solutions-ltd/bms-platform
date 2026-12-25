import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { RETAIL_CURRENCY, retail, type OpenSale, type Sale } from '../../../api/retail';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { EmptyChoice } from '../../../app/ui/EmptyChoice';
import { EmptyState } from '../../../app/ui/EmptyState';
import { KeyFigure, KeyFigureRow } from '../../../app/ui/KeyFigure';
import { Card, RowList } from '../../../app/ui/ListRow';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { PageTitle } from '../../../app/ui/PageFrame';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { branchLabel } from '../../../auth/branch';
import { Amounts } from '../../../components/Amounts';
import { parseMinor } from '../../../components/money';
import { SkeletonList } from '../../../components/states';
import { KeptOnPhone, OfflineFormNote, isKept, useEntrySave } from '../../../offline/keep-entry';
import { keptWords } from '../../../offline/entries';
import { useOutbox } from '../../../offline/offline-context';
import { NothingSaved, nothingSaved, shownError, useReportOffline } from '../../../offline/saved-report';
import { useStaff } from '../context';
import { Covers, useSaysCovers } from '../covers';
import { asOf } from '../covers-words';
import { allPlaces } from '../page-scope';
import { RetailRefused } from '../switched-off';
import {
  allocatableMinor, buildPaymentRequest, oldestFirst, payableSales, paymentMovedOn, paymentProblem, settledPayment, splitCountsWhenPaid, type ManualRow, type PaymentForm,
} from './account-state';
import { useLeave } from './cash-ui';
import { daysTo, dueWords } from './credit-buyers-state';
import { usePersistedDraft } from './idempotency';
import { keptForCustomer, keptOnSale, lessKept } from './kept-payments';
import { showDate } from './maths';
import { PaymentFields } from './payment-fields';
import { ALL_SELLERS, SALE_CREATE, branchesWhere, canOpenAccount, canTakePayments, holds, holdsAt, reachesAt, sellingBranches } from './permissions';
import { PayPanel } from './sale-actions';
import { keyReused, payFailureWords, takesPayment } from './sale-actions-state';
import { SaleRow } from './sale-row';
import { useSales } from './sales-data';
import { ScreenLink } from './screen-link';
import { Problem, buttonAmount, money, useBranchName } from './ui';

// Record payment from a customer (issue #1510, ADR-232): the one page that takes money from a customer who owes, opened from their row in
// Customers who owe, from Collect credit, from Credit sales and from their account, so nobody looks for the sale first. What the money
// pays is the server's rule, never one made here: with customer accounts on, the oldest sales first or the ones chosen (ADR-033); without
// them the server takes a payment on one sale, so the person says which.

const CREDIT_SALES = '/staff/retail/credit-sales';

export const blankPayment = (branchId: string, today: string): PaymentForm => ({ branchId, amount: '', method: 'cash', paidOn: today, manual: false, rows: [] });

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
export function PaymentPanel({ form, open, branches, today, busy, error, shopOf, onChange, onSubmit }: {
  form: PaymentForm;
  open: readonly OpenSale[];
  branches: { id?: string; name?: string; code?: string }[];
  today: string;
  busy?: boolean;
  error?: unknown;
  /** Names the shop of a sale, where the customer owes in more than one. */
  shopOf?: (branchId: string | undefined) => string;
  onChange: (form: PaymentForm) => void;
  onSubmit: () => void;
}) {
  const payable = payableSales(open);
  const todayOnly = splitCountsWhenPaid(form, open);
  const shown = settledPayment(form, open, today);
  const problem = paymentProblem(shown, open, today);
  const amountText = form.amount.trim();
  const preview = !form.manual && problem === null ? oldestFirst(open, buildPaymentRequest(shown).amount_minor, shown.paidOn).parts : [];
  const rowOf = (saleId: string): ManualRow => form.rows.find((r) => r.saleId === saleId) ?? { saleId, text: '' };
  const setRow = (saleId: string, text: string) =>
    onChange({ ...form, rows: [...form.rows.filter((r) => r.saleId !== saleId), { saleId, text }] });
  const shops = new Set(payable.map((s) => s.branch_id));
  const at = (saleId: string) => (shopOf && shops.size > 1 ? `, ${shopOf(open.find((s) => s.sale_id === saleId)?.branch_id)}` : '');
  return (
    <form className="stack" aria-label="Record a payment" data-tour="customer-pay-form" onSubmit={(e) => { e.preventDefault(); if (!problem && !busy) onSubmit(); }}>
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
        <input type="checkbox" style={{ width: 'auto', minHeight: 24, marginRight: 8 }} checked={form.manual} onChange={(e) => onChange({ ...form, manual: e.target.checked, rows: [] })} />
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
              <MoneyAmountInput id={`alloc-${s.sale_id}`} value={rowOf(s.sale_id ?? '').text} onChange={(v) => setRow(s.sale_id ?? '', v)} />
            </div>
          ))}
        </div>
      )}
      {problem && amountText !== '' && <p role="alert" className="rt-flag"><Amounts>{problem}</Amounts></p>}
      <Problem error={error} />
      <ActionBar>
        <BusyButton busy={busy ?? false} type="submit" className="rt-primary" notReady={problem !== null}><ActionWords amount={buttonAmount(parseMinor(form.amount, RETAIL_CURRENCY))}>Save payment</ActionWords></BusyButton>
      </ActionBar>
    </form>
  );
}

/** With customer accounts on: the payment on account, over the sales of every shop where the person may take payments, as the server shares it. */
function AccountPayment({ customerId, name, open, onDone }: { customerId: string; name?: string; open: readonly OpenSale[]; onDone: () => void }) {
  const { me, branch } = useStaff();
  const queryClient = useQueryClient();
  const shopOf = useBranchName();
  // Read here, not handed on: the page may have been opened yesterday (review of #1534).
  const today = useBusinessToday();
  const branches = sellingBranches(branchesWhere(me, SALE_CREATE), undefined);
  const first = branches.find((b) => b.id === branch)?.id ?? (branches.length === 1 ? branches[0]?.id : undefined) ?? '';
  const { key, draft, setDraft, discard, name: draftName } = usePersistedDraft<PaymentForm>(`account-payment:${me.user_id ?? ''}:${customerId}`, blankPayment(first, today));
  // Issue #1055 (ADR-152): offline, or when the network drops, the payment is kept on the phone and keeps the day it was taken.
  const entries = useEntrySave();
  const outbox = useOutbox();
  const mine = lessKept(open.filter((s) => reachesAt(me, SALE_CREATE, s.branch_id)), outbox.items, customerId);
  // A second press before the first request has started must not send a second one: the ref answers at once, the mutation state a render later.
  const sending = useRef(false);
  const pay = useMutation({
    mutationFn: () => {
      const body = buildPaymentRequest(settledPayment(draft, mine, today));
      return entries.save(
        {
          kind: 'account-payment', path: `/api/v1/retail/customers/${customerId}/payments`, body: { ...body }, key, branchId: body.branch_id ?? '',
          detail: name, amountMinor: body.amount_minor, fix: { to: `${CREDIT_SALES}/pay/${customerId}`, draftName, draft },
        },
        () => retail.payOnAccount(customerId, body, key),
      );
    },
    onSuccess: (r) => {
      discard();
      if (isKept(r)) return;
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      onDone();
    },
    onError: (error) => {
      if (paymentMovedOn(error) || keyReused(error)) void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (keyReused(error)) discard();
    },
    onSettled: () => { sending.current = false; },
    meta: {
      success: (r: { receipt_no?: string; amount_minor?: number }) =>
        isKept(r) ? keptWords(r.kept) : `${r.amount_minor !== undefined ? `Payment of ${money(r.amount_minor)}` : 'Payment'} saved${r.receipt_no ? `, receipt ${r.receipt_no}` : ''}`,
    },
  });
  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={entries.another} newLabel="Take another payment" onDone={onDone} />;
  if (payableSales(mine).length === 0) return <EmptyState text="Nothing is left to pay here." />;
  return (
    <>
      {entries.offlineMode && <OfflineFormNote what="payment" />}
      <PaymentPanel
        form={draft} open={mine} branches={branches} today={today} busy={pay.isPending} error={payFailureWords(pay.error, false)} shopOf={shopOf}
        onChange={setDraft}
        onSubmit={() => {
          if (sending.current) return;
          sending.current = true;
          pay.mutate();
        }}
      />
    </>
  );
}

/** Without customer accounts the server takes a payment on one sale: the person taps the sale, the oldest first. A lone one is open at once. */
function SalePayment({ sales, onDone }: { sales: readonly Sale[]; onDone: () => void }) {
  const { me } = useStaff();
  const nameOf = useBranchName();
  const today = useBusinessToday();
  const outbox = useOutbox();
  const all = [...sales]
    .sort((a, b) => (a.sale_date ?? '').localeCompare(b.sale_date ?? '') || (a.created_at ?? '').localeCompare(b.created_at ?? ''))
    .map((s) => ({ ...s, balance_minor: Math.max(0, (s.balance_minor ?? 0) - keptOnSale(outbox.items, s.id)) }));
  const payable = all.filter((s) => takesPayment(s) && holdsAt(me, SALE_CREATE, s.branch_id));
  // Chosen once, as the page opens: after a payment the next sale is never opened by itself, or a hurried second press would pay it.
  const [chosen, setChosen] = useState<string | null>(() => (payable.length === 1 ? payable[0]?.id ?? null : null));
  const sale = all.find((s) => s.id === chosen);
  const shops = new Set(payable.map((s) => s.branch_id));
  if (sale) {
    return (
      <>
        <p data-testid="paying-sale">For {sale.sale_no ? `sale ${sale.sale_no}` : 'the sale'} of {showDate(sale.sale_date)}, {nameOf(sale.branch_id)}.</p>
        <PayPanel
          key={sale.id} sale={sale} full={false} bar
          onDone={() => (payable.length > 1 ? setChosen(null) : onDone())}
          onPaid={() => (payable.some((s) => s.id !== sale.id) ? setChosen(null) : onDone())}
        />
      </>
    );
  }
  if (payable.length === 0) return <EmptyState text="Nothing is left to pay here." />;
  return (
    <div data-tour="customer-pay-form">
      <Card title="Which sale is it for?">
        <RowList label="Which sale is it for?">
          {payable.map((s) => (
            <SaleRow key={s.id} sale={s} today={today} onOpen={setChosen} dated buyer={false} branchOf={shops.size > 1 ? nameOf : undefined} amount={s.balance_minor} due={dueWords(s.due_date ? daysTo(s.due_date, today) : undefined)} />
          ))}
        </RowList>
      </Card>
    </div>
  );
}

export function CustomerPaymentScreen({ customerId }: { customerId: string }) {
  const { me } = useStaff();
  const offline = useReportOffline();
  const outbox = useOutbox();
  const leave = useLeave(CREDIT_SALES);
  const allowed = canTakePayments(me);
  const accounts = canOpenAccount(me);
  const balance = useQuery({ queryKey: ['retail', 'account-balance', customerId], queryFn: () => retail.customerBalance(customerId), enabled: allowed });
  const account = useQuery({ queryKey: ['retail', 'account', customerId], queryFn: () => retail.customerAccount(customerId), enabled: allowed && accounts });
  // Each sale as a sale: the server's own list of what this customer still owes, read whole before one is chosen.
  const { query: sales, items } = useSales({ customerId, paymentMethod: 'credit', status: 'completed', owing: 'open' }, allowed && !accounts);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = sales;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  useSaysCovers(account.data?.covers);
  if (!allowed) return <RetailRefused title="Record payment" screen="creditSales" may={canTakePayments} />;

  const reads = accounts ? [balance, account] : [balance, sales];
  const listed = accounts || (sales.data !== undefined && !sales.isPlaceholderData && !hasNextPage);
  const ready = balance.data && listed && (!accounts || account.data);
  const failed = shownError({ data: undefined, error: balance.error ?? (accounts ? account.error : sales.error) });
  const open = balance.data?.open_sales ?? [];
  const name = account.data?.name ?? items[0]?.buyer_name;
  const fees = balance.data?.delivery_fees_owed_minor ?? 0;
  const kept = keptForCustomer(outbox.items, customerId, open.map((s) => s.sale_id));
  // The server says a sale is imported on the account's list only while customer accounts are on, else on the sale itself.
  const imported = new Set([...open.filter((s) => s.historical).map((s) => s.sale_id), ...items.filter((s) => s.historical).map((s) => s.id)]);
  const sum = (of: readonly OpenSale[]) => of.reduce((total, s) => total + (s.balance_minor ?? 0), 0);
  const reaches = (s: OpenSale) => (accounts ? reachesAt : holdsAt)(me, SALE_CREATE, s.branch_id);
  const covers = account.data?.covers ? <Covers of={account.data.covers} days={asOf(account.data.as_of)} /> : <Covers place={allPlaces(me, 'retail.sale.read')} />;
  return (
    <main className="rt">
      <PageTitle title="Record payment" />
      {!ready ? (
        reads.some((r) => nothingSaved(r, offline)) ? <NothingSaved />
          : failed ? <><Problem error={failed} /><button type="button" onClick={() => reads.forEach((r) => void r.refetch())}>Try again</button></>
            : <SkeletonList label="Loading what they owe" />
      ) : (
        <>
          <KeyFigure tour="customer-pay-owed" label={`${name ?? 'This customer'} owes`} covers={covers} value={money((balance.data?.balance_minor ?? 0) + fees)} note={holds(me, ALL_SELLERS) ? undefined : 'Sales other people made count too'}>
            {fees > 0 && <KeyFigureRow label="Of it, delivery fees, paid on the order" value={money(fees)} />}
          </KeyFigure>
          {(balance.data?.delivery_fees ?? []).map((f) => <ScreenLink key={f.order_id} screen="orders" to={`/staff/retail/orders/${f.order_id ?? ''}`}>{`Order ${f.order_no ?? ''}`}</ScreenLink>)}
          <NotHereNote imported={sum(open.filter((s) => imported.has(s.sale_id)))} elsewhere={sum(open.filter((s) => !imported.has(s.sale_id) && !reaches(s)))} />
          {kept > 0 && <p className="hint" data-testid="payments-waiting"><Amounts>{money(kept)}</Amounts> from this customer is saved on this phone and not sent yet. What they owe above is as last loaded.</p>}
          {accounts
            ? <AccountPayment key={customerId} customerId={customerId} name={name} open={open} onDone={leave} />
            : <SalePayment key={customerId} sales={items} onDone={leave} />}
        </>
      )}
    </main>
  );
}

const route = getRouteApi('/staff/retail/credit-sales/pay/$customerId');

export function CustomerPaymentPage() {
  return <CustomerPaymentScreen customerId={route.useParams().customerId} />;
}

export const Route = createLazyRoute('/staff/retail/credit-sales/pay/$customerId')({ component: CustomerPaymentPage });
