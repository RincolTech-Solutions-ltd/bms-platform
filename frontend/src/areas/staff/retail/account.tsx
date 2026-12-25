import { HowPaid, MONEY_WAYS } from '../../../app/ui/HowPaid';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { Fragment, useRef, useState } from 'react';
import { GroupedCards, useCategoryGroups } from './category-groups';
import { monthLabel } from './cash-state';
import { BranchLink, SaleLink } from './screen-link';
import { PageTitle } from '../../../app/ui/PageFrame';
import { BusyButton } from '../../../app/ui/BusyButton';
import { HeldNote, useClash } from '../../../app/ui/clash';
import { ChangedByOther, ChangedMeanwhile, alreadyIn, inWords, isStale, useEditForm } from '../../../app/ui/edit-form';
import { retail, type AccountPayment, type CustomerAccount, type OpenSale, type Statement } from '../../../api/retail';
import { branchLabel } from '../../../auth/branch';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { SkeletonList } from '../../../components/states';
import { Covers, useSaysCovers } from '../covers';
import { asOf } from '../covers-words';
import { useStaff } from '../context';
import {
  MIN_REASON, accountFormOf, accountProblem, accountRequest, allocatableMinor, buildPaymentRequest, defaultStatementRange, settledPayment, splitCountsWhenPaid, kindWords, limitWords, methodWords, oldestFirst,
  BLANK_PAYMENT, paymentFormOf, payableSales, paymentProblem, reversalKeys, termsWords, type AccountForm, type ManualRow, type PaymentDraft, type PaymentForm,
} from './account-state';
import { keyReused, payFailureWords } from './sale-actions-state';
import { draftInProgress, usePersistedDraft, newIdempotencyKey, withChoices } from './idempotency';
import { keptForCustomer, lessKept } from './kept-payments';
import { KeptOnPhone, OfflineFormNote, SentNotRead, isKept, refusedForCertain, useEntrySave } from '../../../offline/keep-entry';
import { useOutbox } from '../../../offline/offline-context';
import { keptWords } from '../../../offline/entries';
import { keptEntries, notInRead } from '../../../offline/kept-money';
import { CREDIT_MANAGE, DOCUMENT_ISSUE, SALE_VOID, branchesWhere, canIssueDocuments, canOpenAccount, holds, holdsAt, sellingBranches } from './permissions';
import { openMadePdf } from './documents-ui';
import { ContactLinks } from './contact-links';
import { Problem, changeFailureText, money, reloadIfStale, useToast } from './ui';
import { showDate } from './maths';
import { PeriodButton } from '../../../app/ui/ReportHead';
import { Hint } from '../../../app/ui/Hint';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { EmptyChoice } from '../../../app/ui/EmptyChoice';
import { ReasonField, reasonToSend, useChangeReasons } from './change-reasons';
import { Amounts } from '../../../components/Amounts';
import { DateField } from '../../../app/ui/DateField';
import { RetailRefused } from '../switched-off';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';

// One credit buyer's account (customer_accounts capability, ADR-033, issue #196): the limit and the terms, what is owed,
// payment on account, the payments taken, and the statement. A seller opens it from Credit buyers or Credit control; the
// limit and terms are set only with retail.credit.manage, a reversal needs retail.sale.void. The server decides every one
// of them again, and counts what is owed over the caller's branch scope.

/** What the limit and the terms mean, however they are written: "" is none. */
const accountValue = (key: string, d: AccountForm): unknown => (key === 'limit' ? accountRequest(d).credit_limit_minor : accountRequest(d).terms_days) ?? null;
const accountWords = (key: string, d: AccountForm): string => {
  const value = accountValue(key, d) as number | null;
  return value === null ? 'none' : key === 'limit' ? money(value) : `${value} ${value === 1 ? 'day' : 'days'}`;
};

/** The summary of the account, and the form that sets the limit and the terms for whoever may (retail.credit.manage). */
export function AccountSummary({ account, canManage, busy, error, onSave, onRead }: {
  account: CustomerAccount;
  canManage: boolean;
  busy?: boolean;
  error?: unknown;
  /** Saves over this version of the account, and throws when it was not saved; `error` says any other failure than a stale one. */
  onSave: (form: AccountForm, version: number) => Promise<unknown>;
  /** The account as it is now, read after a save was refused. */
  onRead?: () => Promise<CustomerAccount | undefined>;
}) {
  // Over the account as it was when the form opened (issue #1436): the server takes the limit and the terms together, so an untouched
  // one goes as it was then, with that version, and a limit someone else changed meanwhile is never put back.
  const edit = useEditForm<CustomerAccount>();
  const { from } = edit;
  const [form, setForm] = useState<AccountForm>(accountFormOf(account));
  // A limit is money: where both changed it, Save waits until one is chosen.
  const clash = useClash<AccountForm>({ id: 'credit', saveId: 'credit-save', value: accountValue, label: (key) => (key === 'limit' ? 'Credit limit' : 'Payment terms'), words: accountWords });
  const held = clash.open(form).length > 0;
  const editing = from !== null;
  const problem = accountProblem(form);
  const save = async () => {
    if (!from) return;
    const was = accountFormOf(from);
    const changed = (['limit', 'terms'] as const).filter((key) => accountValue(key, form) !== accountValue(key, was));
    if (changed.length === 0) return edit.close();
    try {
      await edit.save({
        send: (version) => onSave(form, version), read: async () => onRead?.(), fields: accountFormOf, already: (now) => alreadyIn(was, form, accountFormOf(now), accountValue),
      }, inWords(...changed.map((key) => `${key === 'limit' ? 'credit limit' : 'payment terms'} ${accountWords(key, form)}`)));
      edit.close();
    } catch (error) {
      // A stale save is said beside Save, any other failure below it.
      if (error instanceof ChangedByOther && error.now) setForm(clash.refuse(was, form, accountFormOf(error.now as CustomerAccount)));
    }
  };
  return (
    <section aria-label="Account" className="rt-card" data-tour="account-summary">
      <p className="rt-total" data-testid="owed"><Covers of={account.covers} days={asOf(account.as_of)} /><Amounts>{account.balance_minor && account.balance_minor > 0 ? `Owes ${money(account.balance_minor)}` : 'Owes nothing'}</Amounts></p>
      <Hint>Counted over the branches you may read. A payment on account pays these sales.</Hint>
      {(account.delivery_fees ?? []).length > 0 && (
        <div data-testid="delivery-fees-owed">
          <p className="rt-total"><Covers of={account.covers} days={asOf(account.as_of)} />Also owes in delivery fees <Amounts>{money(account.delivery_fees_owed_minor ?? 0)}</Amounts></p>
          <p className="hint">Paid on each order:</p>
          <ul>
            {(account.delivery_fees ?? []).map((f) => (
              <li key={f.order_id}>
                <Link to="/staff/retail/orders/$orderId" params={{ orderId: f.order_id ?? '' }}>Order {f.order_no}</Link>, sale <SaleLink saleId={f.sale_id} credit>{f.sale_no}</SaleLink>: <Amounts>{money(f.fee_minor ?? 0)}</Amounts>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p data-testid="limit"><Amounts>{limitWords(account, money)}</Amounts></p>
      <p data-testid="terms">{termsWords(account.terms_days)}</p>
      {canManage && !editing && (
        <p><button type="button" className="btn-sm" onClick={() => { clash.clear(); setForm(accountFormOf(account)); edit.open(account); }}>Change the limit and terms</button></p>
      )}
      {canManage && editing && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (!problem && !busy && !held) void save();
          }}
        >
          <label htmlFor="credit-limit">Credit limit (leave empty for no limit)</label>
          <MoneyAmountInput id="credit-limit" value={form.limit} onChange={(v) => setForm({ ...form, limit: v })} aria-invalid={problem !== null} />
          <label htmlFor="credit-terms">Payment terms in days (leave empty for none)</label>
          <input id="credit-terms" inputMode="numeric" value={form.terms} onChange={(e) => setForm({ ...form, terms: e.target.value })} aria-invalid={problem !== null} />
          <Hint full>A credit sale to this buyer is refused above the limit unless someone who may override gives a reason. The terms set the date a sale falls due.</Hint>
          {problem && <p role="alert" className="rt-flag"><Amounts>{problem}</Amounts></p>}
          {edit.refused && !edit.refused.fresh && <ChangedMeanwhile name={account.name ?? 'this account'} refused={edit.refused} />}
          {clash.notice(account.name ?? 'this account', form, (key, value) => setForm((f) => ({ ...f, [key]: value })))}
          <p className="cluster">
            <BusyButton id="credit-save" busy={busy ?? false} type="submit" disabled={problem !== null || held}>Save</BusyButton>
            {held && <HeldNote id="credit" />}
            <button type="button" className="btn-ghost" onClick={edit.close}>Cancel</button>
          </p>
        </form>
      )}
      <Problem error={error} />
    </section>
  );
}

export const blankPayment = (branchId: string, today: string): PaymentForm => paymentFormOf(BLANK_PAYMENT, branchId, today);

/**
 * Payment on account: money from the buyer that is not tied to one sale. Oldest sale first unless the cashier chooses the
 * sales; the form shows where the money would go before anything is saved. Imported sales are not offered (they were
 * never posted to the ledger and are paid on their own).
 */
export function PaymentPanel({ form, open, branches, today, busy, error, onChange, onSubmit }: {
  form: PaymentForm;
  open: readonly OpenSale[];
  branches: { id?: string; name?: string; code?: string }[];
  today: string;
  busy?: boolean;
  error?: unknown;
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
  return (
    <section aria-label="Payment on account" className="rt-card" data-tour="account-pay">
      <h2>Take a payment</h2>
      {payable.length === 0 ? (
        <p className="empty-state">{open.some((s) => s.historical && (s.balance_minor ?? 0) > 0) ? 'What this buyer owes is from imported sales; pay those from the sale itself.' : open.length > 0 ? 'Nothing is left to pay here.' : 'This buyer owes nothing.'}</p>
      ) : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!problem && !busy) onSubmit(); }}>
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
          <label htmlFor="pay-amount">Amount received</label>
          <MoneyAmountInput id="pay-amount" value={form.amount} onChange={(v) => onChange({ ...form, amount: v })} />
          <HowPaid id="pay-method" ways={MONEY_WAYS} value={form.method} onChange={(method) => onChange({ ...form, method })} />
          <DateField id="pay-date" label="Date received" value={shown.paidOn} min={todayOnly ? today : undefined} max={today} readOnly={todayOnly} onChange={(paidOn) => onChange({ ...form, paidOn })} />
          {todayOnly && <p className="hint" data-testid="account-pay-today-only">A payment is dated today. If you took the money earlier, ask your administrator.</p>}
          <label className="check">
            <input type="checkbox" style={{ width: 'auto', minHeight: 24, marginRight: 8 }} checked={form.manual} onChange={(e) => onChange({ ...form, manual: e.target.checked, rows: [] })} />
            Choose which sales it pays
          </label>
          {!form.manual && preview.length > 0 && (
            <div data-testid="pay-preview">
              <p className="hint">The oldest sales are paid first:</p>
              <ul>
                {preview.map((p) => <li key={p.saleId}>{p.saleNo}: <Amounts>{money(p.amountMinor)}</Amounts></li>)}
              </ul>
            </div>
          )}
          {form.manual && (
            <div className="stack" data-testid="pay-manual">
              {payable.map((s) => (
                <div key={s.sale_id}>
                  <label htmlFor={`alloc-${s.sale_id}`}><span>{s.sale_no}, {showDate(s.sale_date)}, owes <Amounts>{money(s.balance_minor ?? 0)}</Amounts></span></label>
                  <MoneyAmountInput id={`alloc-${s.sale_id}`} value={rowOf(s.sale_id ?? '').text} onChange={(v) => setRow(s.sale_id ?? '', v)} />
                </div>
              ))}
            </div>
          )}
          {problem && amountText !== '' && <p role="alert" className="rt-flag"><Amounts>{problem}</Amounts></p>}
          <Problem error={error} />
          <BusyButton busy={busy ?? false} type="submit" className="rt-primary" notReady={problem !== null}>Save payment</BusyButton>
        </form>
      )}
    </section>
  );
}

/** The payments taken on account, newest first. A reversal undoes a payment as a whole; to change who it pays, reverse it and take it again. */
export function ReceiptList({ items, canReverse, busy, error, nameOf, onReverse, more = false, waiting }: {
  items: readonly AccountPayment[];
  /** A reversal of this receipt is kept on the phone, not sent yet (issue #1055, review of #1057): it is not offered again. */
  waiting?: (receiptId: string | undefined) => 'kept' | 'sent' | undefined;
  /** Older payments exist: the last month's count is of the loaded ones only, so it says "so far" (issue #798). */
  more?: boolean;
  canReverse: (branchId: string | undefined) => boolean;
  busy?: boolean;
  error?: unknown;
  nameOf: (branchId: string | undefined) => string;
  onReverse: (receipt: AccountPayment, reason: string) => void;
}) {
  const [reversing, setReversing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const asked = useChangeReasons();
  // One header per month with how many payments it holds (rule 1, issue #798), open while the list is short.
  const months = useCategoryGroups({ screen: 'account-payments', items: [...items], categoryOf: (r) => monthLabel(r.paid_on) || 'No date', resetKey: '', searching: false, keepOrder: true, noun: ['payment', 'payments'], more });
  if (items.length === 0) return <p className="empty-state">No payment has been taken on account yet.</p>;
  return (
    <>
    <Problem error={error} />
    <GroupedCards
      state={months}
      renderItem={(r) => (
        <li key={r.id} className="rt-card" data-testid={`receipt-${r.receipt_no}`}>
          <p>
            <strong>{r.receipt_no}</strong> {r.status === 'reversed' && <span className="badge badge-warning">Reversed</span>}
            <br />
            <Amounts>{money(r.amount_minor ?? 0)}</Amounts> by {methodWords(r.method)} on {showDate(r.paid_on)}, received at <BranchLink branchId={r.branch_id}>{nameOf(r.branch_id)}</BranchLink>.
          </p>
          <p className="hint">
            {(r.allocations ?? []).map((a, i) => (
              <Fragment key={a.sale_id ?? i}>{i > 0 && ', '}<SaleLink saleId={a.sale_id} credit>{a.sale_no}</SaleLink> <Amounts>{money(a.amount_minor ?? 0)}</Amounts></Fragment>
            ))}
            {r.allocation === 'manual' ? ' (chosen by hand)' : ''}
          </p>
          {r.status === 'reversed' && <p className="hint">Reversed: {r.reverse_reason}</p>}
          {r.status !== 'reversed' && waiting?.(r.id) && <p className="hint" data-testid="reversal-waiting">{waiting(r.id) === 'sent' ? 'The reversal is sent. The payments are being loaded again.' : 'Reversal saved on this phone. It is sent when the phone is back online.'}</p>}
          {r.status !== 'reversed' && !waiting?.(r.id) && canReverse(r.branch_id) && reversing !== r.id && (
            <p><button type="button" className="btn-sm" onClick={() => { setReversing(r.id ?? null); setReason(''); }} aria-label={`Reverse payment ${r.receipt_no}`}>Reverse</button></p>
          )}
          {reversing === r.id && (
            <form className="stack" onSubmit={(e) => { e.preventDefault(); const why = reasonToSend(asked, reason, MIN_REASON); if (why !== null && !busy) { onReverse(r, why); setReversing(null); } }}>
              <ReasonField id={`reverse-${r.id}`} label={`Why is it reversed? (at least ${MIN_REASON} characters)`} value={reason} onChange={setReason} asked={asked} />
              <Hint full>The sales owe this money again. To pay different sales, take the payment again afterwards.</Hint>
              <p className="cluster">
                <BusyButton busy={busy ?? false} type="submit" disabled={reasonToSend(asked, reason, MIN_REASON) === null}>Reverse this payment</BusyButton>
                <button type="button" className="btn-ghost" onClick={() => setReversing(null)}>Cancel</button>
              </p>
            </form>
          )}
        </li>
      )}
    />
    </>
  );
}

/** The statement: the opening balance, each movement with the running balance, the closing balance, and the imported sales apart. */
export function StatementView({ statement }: { statement: Statement }) {
  const lines = statement.lines ?? [];
  const imported = statement.before_system_start;
  return (
    <div data-testid="statement">
      <div className="table-wrap" tabIndex={0}>
        <table>
          <caption className="hint">From {statement.from} to {statement.to}</caption>
          <thead>
            <tr><th>Date</th><th>What</th><th className="num">Owed</th><th className="num">Paid</th><th className="num">Balance</th></tr>
          </thead>
          <tbody>
            <tr className="row-total"><td colSpan={4}><strong>Opening balance</strong></td><td className="num">{money(statement.opening_minor ?? 0)}</td></tr>
            {lines.map((l, i) => (
              <tr key={`${l.kind}-${l.reference}-${i}`}>
                <td>{l.date}</td>
                <td>{kindWords(l.kind)}<br /><span className="hint">{l.reference}{l.method ? `, ${methodWords(l.method)}` : ''}</span></td>
                <td className="num">{l.debit_minor ? money(l.debit_minor) : ''}</td>
                <td className="num">{l.credit_minor ? money(l.credit_minor) : ''}</td>
                <td className="num">{money(l.balance_minor ?? 0)}</td>
              </tr>
            ))}
            <tr className="row-total"><td colSpan={4}><strong>Closing balance</strong></td><td className="num"><strong><Amounts>{money(statement.closing_minor ?? 0)}</Amounts></strong></td></tr>
          </tbody>
        </table>
      </div>
      {lines.length === 0 && <p className="empty-state">Nothing happened on this account in these dates.</p>}
      {imported && (imported.sales ?? []).length > 0 && (
        <section aria-label="Before system start" data-testid="before-system-start">
          <h3>Before system start</h3>
          <Hint full>These credit sales were brought in from the old records. They are not in the accounts of this system, so they are listed apart and are not in the closing balance above.</Hint>
          <ul>
            {(imported.sales ?? []).map((s) => <li key={s.sale_id}><SaleLink saleId={s.sale_id} credit>{s.sale_no}</SaleLink>, {showDate(s.sale_date)}: <Amounts>{money(s.total_minor ?? 0)}</Amounts></li>)}
          </ul>
          <p className="rt-total">With these, the buyer owes <Amounts>{money(statement.balance_minor ?? 0)}</Amounts></p>
        </section>
      )}
    </div>
  );
}

const route = getRouteApi('/staff/retail/accounts/$customerId');

/**
 * Issue #1055 (ADR-152 decision 3): what a reversal does with no network, said before Reverse is pressed. The server judges it
 * against the receipt as it is when the reversal arrives, so one reversed or changed meanwhile is refused, never applied blind.
 */
export const REVERSE_OFFLINE_BEFORE =
  'You are offline. A reversal is kept on this phone and checked against this account when it is sent: if the payment was reversed or changed since, it is refused and shown in the bar.';

export function AccountPage() {
  const { me, branch } = useStaff();
  const { customerId } = route.useParams();
  return <AccountScreen customerId={customerId} me={me} branch={branch} />;
}

export function AccountScreen({ customerId, me, branch }: { customerId: string; me: ReturnType<typeof useStaff>['me']; branch: string | null }) {
  const queryClient = useQueryClient();
  const { show, toast } = useToast();
  const allowed = canOpenAccount(me);
  const today = useBusinessToday();
  const range = defaultStatementRange();
  const [from, setFrom] = useState(range.from);
  const [to, setTo] = useState(range.to);
  // One key per receipt: a failed reversal of one receipt must not give the next receipt the same key on another path.
  const reverseKeys = useRef(reversalKeys(newIdempotencyKey));
  const payBranches = sellingBranches(branchesWhere(me, 'retail.sale.create'), undefined);
  const firstBranch = payBranches.find((b) => b.id === branch)?.id ?? (payBranches.length === 1 ? payBranches[0]?.id : undefined) ?? '';
  const draftOf = `account-payment:${me.user_id ?? ''}:${customerId}`;
  // A form only looked at holds nothing the person chose, so it opens as new (one kept by an older app holds its day and shop).
  const { key, draft, setDraft, discard, name } = usePersistedDraft<PaymentDraft>(draftOf, BLANK_PAYMENT, (saved) => (draftInProgress(draftOf) ? saved : BLANK_PAYMENT));
  const form = paymentFormOf(draft, firstBranch, today);
  // Issue #1055 (ADR-152): offline, or when the network drops, a payment and a reversal are kept on the phone and sent once
  // online, each under its own key; the payment keeps the day it was taken.
  const payEntries = useEntrySave();
  const reverseEntries = useEntrySave();
  // What waits on this phone for this buyer (review of #1057): a reversal kept is not offered again, and payments kept are
  // said above the form, since the balance the phone shows is the one it last loaded.
  const outbox = useOutbox();
  // A refused entry is not waiting (third review of #1057): it shows in the bar with Fix, and is not counted here.
  // Kept, or sent and not in the list of payments yet: it is not offered again.
  const reversalWaits = (id: string | undefined) => {
    const found = notInRead(outbox, payments).find((i) => i.entry?.kind === 'payment-reversal' && i.entry.path === `/api/v1/retail/customers/${customerId}/payments/${id ?? ''}/reverse`);
    return found && (found.state === 'sent' ? 'sent' as const : 'kept' as const);
  };
  const account = useQuery({ queryKey: ['retail', 'account', customerId], queryFn: () => retail.customerAccount(customerId), enabled: allowed });
  const balance = useQuery({ queryKey: ['retail', 'account-balance', customerId], queryFn: () => retail.customerBalance(customerId), enabled: allowed });
  const payments = useInfiniteQuery({
    queryKey: ['retail', 'account-payments', customerId],
    queryFn: ({ pageParam }) => retail.listAccountPayments(customerId, pageParam ? { cursor: pageParam } : undefined),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: allowed,
  });
  // What can be paid is what the server last said, less the payments it did not know of then (ADR-152 decision 7): on the account, and
  // on one of the sales listed. Both are said, so it is never lower without a word why.
  const owing = balance.data?.open_sales ?? [];
  const ids = owing.map((o) => o.sale_id);
  const unread = notInRead(outbox, balance);
  const open = lessKept(owing, unread, customerId);
  const keptPayments = keptForCustomer(keptEntries(outbox), customerId, ids);
  const sentPayments = keptForCustomer(unread, customerId, ids) - keptPayments;
  const ranged = from !== '' && to !== '' && from <= to;
  const statement = useQuery({ queryKey: ['retail', 'account-statement', customerId, from, to], queryFn: () => retail.customerStatement(customerId, { from, to }), enabled: allowed && ranged });
  // The buyer's phone (issue #817): the account carries no contact, so it is read from the customer list searched by the name,
  // page by page until this buyer is found (a few pages at most: many buyers of one name is rare).
  const buyerName = account.data?.name ?? '';
  const buyer = useQuery({
    queryKey: ['retail', 'account-contact', customerId, buyerName],
    queryFn: async ({ signal }) => {
      let cursor: string | undefined;
      for (let pages = 0; pages < 5; pages++) {
        const page = await retail.listCustomerPage({ query: buyerName, ...(cursor ? { cursor } : {}), signal });
        const found = (page.items ?? []).find((c) => c.id === customerId);
        if (found || !page.next_cursor) return found?.contact ?? null;
        cursor = page.next_cursor;
      }
      return null;
    },
    enabled: allowed && buyerName !== '',
  });
  useCrumbLabel(account.data?.name);
  const done = (text: string) => { show(text, 'success'); void queryClient.invalidateQueries({ queryKey: ['retail'] }); };
  const save = useMutation({
    mutationFn: ({ form, version }: { form: AccountForm; version: number }) => retail.setCustomerAccount(customerId, version, accountRequest(form)),
    onSuccess: () => done('Credit limit and terms saved'),
    onError: (error) => reloadIfStale(error, queryClient),
  });
  const pay = useMutation({
    // Until the server refuses for certain, a second try sends the same day and shop, also ones nobody chose.
    onMutate: () => setDraft((d) => ({ ...d, tried: { paidOn: form.paidOn, branchId: form.branchId } })),
    mutationFn: () => {
      const taken = settledPayment(form, open, today);
      const body = buildPaymentRequest(taken);
      return payEntries.save(
        {
          kind: 'account-payment', path: `/api/v1/retail/customers/${customerId}/payments`, body: { ...body }, key, branchId: body.branch_id ?? '',
          detail: account.data?.name, amountMinor: body.amount_minor, fix: { to: `/staff/retail/accounts/${customerId}`, draftName: name, draft: taken },
        },
        () => retail.payOnAccount(customerId, body, key),
      );
    },
    onSuccess: (r) => {
      discard();
      if (isKept(r)) return;
      done(r.receipt_no ? `Receipt ${r.receipt_no} saved` : 'Payment saved');
    },
    onError: (error) => {
      if (refusedForCertain(error)) setDraft((d) => ({ ...d, tried: undefined }));
      if (!keyReused(error)) return;
      discard();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
  });
  const reverse = useMutation({
    mutationFn: (v: { receipt: AccountPayment; reason: string }) => {
      const id = v.receipt.id ?? '';
      const reverseKey = reverseKeys.current.keyFor(id, v.reason);
      return reverseEntries.save(
        {
          kind: 'payment-reversal', path: `/api/v1/retail/customers/${customerId}/payments/${id}/reverse`, body: { reason: v.reason }, key: reverseKey,
          branchId: v.receipt.branch_id ?? '', detail: `${v.receipt.receipt_no ?? 'receipt'}, ${account.data?.name ?? ''}`.replace(/, $/, ''), amountMinor: v.receipt.amount_minor,
        },
        () => retail.reverseAccountPayment(customerId, id, v.reason, reverseKey),
      );
    },
    onSuccess: (r, v) => {
      reverseKeys.current.done(v.receipt.id ?? '');
      if (isKept(r)) {
        reverseEntries.another();
        show(keptWords(r.kept), 'success');
        return;
      }
      done(r.receipt_no ? `Receipt ${r.receipt_no} reversed` : 'Payment reversed');
    },
  });
  // The statement as a PDF (documents capability, issue #197): rendered as at today for the dates chosen, never stored.
  // toast-exempt: saves nothing: it only opens the statement PDF in a new tab and saves nothing
  const statementPdf = useMutation({ mutationFn: () => openMadePdf(() => retail.customerStatementPdf(customerId, { from, to })) });
  useSaysCovers(account.data?.covers);
  const nameOf = (id: string | undefined) => branchLabel((me.branches ?? []).find((b) => b.id === id));
  if (!allowed) return <RetailRefused title="Customer account" screen="customerAccounts" may={canOpenAccount} />;
  return (
    <main className="rt">
      <PageTitle title={account.data?.name ?? 'Customer account'} />
      {buyer.data && <p className="hint">{buyer.data}</p>}
      <ContactLinks contact={buyer.data} name={account.data?.name} />
      {account.isPending && <SkeletonList label="Loading the account" />}
      <Problem error={account.error} />
      {account.data && (
        <AccountSummary
          account={account.data}
          canManage={holds(me, CREDIT_MANAGE)}
          busy={save.isPending}
          error={isStale(save.error) ? null : save.error && new Error(changeFailureText(save.error))}
          onSave={(form, version) => save.mutateAsync({ form, version })}
          onRead={() => retail.customerAccount(customerId)}
        />
      )}
      {payEntries.offlineMode && holds(me, 'retail.sale.create') && <OfflineFormNote what="payment" />}
      {keptPayments > 0 && <p className="hint" data-testid="payments-waiting"><Amounts>{money(keptPayments)}</Amounts> of payments from this buyer is saved on this phone and not sent yet. What they owe above is as last loaded.</p>}
      {sentPayments > 0 && <SentNotRead minor={sentPayments} />}
      {payEntries.kept && <KeptOnPhone item={payEntries.kept} onNew={payEntries.another} newLabel="Take another payment" />}
      {holds(me, 'retail.sale.create') && balance.data && !payEntries.kept && (
        <PaymentPanel
          form={form}
          open={open}
          branches={payBranches}
          today={today}
          busy={pay.isPending}
          error={payFailureWords(pay.error, false)}
          onChange={(next) => setDraft((d) => withChoices(d, form, next))}
          onSubmit={() => pay.mutate()}
        />
      )}
      <section aria-label="Payments taken" data-tour="account-payments">
        <h2>Payments taken</h2>
        {reverseEntries.offlineMode && <p className="hint" data-testid="reverse-offline-before">{REVERSE_OFFLINE_BEFORE}</p>}
        <ReceiptList
          items={payments.data?.pages.flatMap((p) => p.items ?? []) ?? []}
          more={payments.hasNextPage}
          canReverse={(b) => holdsAt(me, SALE_VOID, b)}
          waiting={reversalWaits}
          busy={reverse.isPending}
          error={reverse.error}
          nameOf={nameOf}
          onReverse={(receipt, reason) => reverse.mutate({ receipt, reason })}
        />
        {payments.hasNextPage && (
          <>
            <Hint>These are the latest payments. Older ones are not shown yet.</Hint>
            <button type="button" onClick={() => void payments.fetchNextPage()} disabled={payments.isFetchingNextPage}>
              {payments.isFetchingNextPage ? 'Loading' : 'Show older payments'}
            </button>
          </>
        )}
      </section>
      <section aria-label="Statement" data-tour="account-statement">
        <h2>Statement</h2>
        <div className="rh-row"><PeriodButton from={from} to={to} label="Days of the statement" onChange={(range) => { setFrom(range.from); setTo(range.to); }} /></div>
        {!ranged && <p role="alert" className="rt-flag">The start date must not be after the end date.</p>}
        {statement.isPending && ranged && <SkeletonList label="Loading the statement" />}
        <Problem error={statement.error} />
        {statement.data && <StatementView statement={statement.data} />}
        {canIssueDocuments(me) && holds(me, DOCUMENT_ISSUE) && (
          <p>
            <BusyButton busy={statementPdf.isPending} type="button" disabled={!ranged} data-tour="account-statement-pdf" onClick={() => statementPdf.mutate()}>
              Open the statement as a PDF
            </BusyButton>
            <Problem error={statementPdf.error} />
          </p>
        )}
      </section>
      {toast}
    </main>
  );
}

export const Route = createLazyRoute('/staff/retail/accounts/$customerId')({ component: AccountPage });
