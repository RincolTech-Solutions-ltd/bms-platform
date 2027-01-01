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
import { retail, type AccountPayment, type CustomerAccount, type Statement } from '../../../api/retail';
import { branchLabel } from '../../../auth/branch';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { SkeletonList } from '../../../components/states';
import { Covers, useSaysCovers } from '../covers';
import { asOf } from '../covers-words';
import { useStaff } from '../context';
import { MIN_REASON, accountFormOf, accountProblem, accountRequest, defaultStatementRange, kindWords, limitWords, methodWords, reversalKeys, termsWords, type AccountForm } from './account-state';
import { newIdempotencyKey } from './idempotency';
import { keptForCustomer } from './kept-payments';
import { RecordPaymentLink } from './record-payment-link';
import { SentNotRead, isKept, useEntrySave } from '../../../offline/keep-entry';
import { keptEntries, notInRead } from '../../../offline/kept-money';
import { useOutbox } from '../../../offline/offline-context';
import { keptWords } from '../../../offline/entries';
import { CREDIT_MANAGE, DOCUMENT_ISSUE, SALE_VOID, canIssueDocuments, canOpenAccount, canPay, holds, holdsAt } from './permissions';
import { openMadePdf } from './documents-ui';
import { ContactLinks } from './contact-links';
import { Problem, changeFailureText, money, reloadIfStale, useToast } from './ui';
import { showDate } from './maths';
import { PeriodButton } from '../../../app/ui/ReportHead';
import { Hint } from '../../../app/ui/Hint';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { useLateWords, useTypedBox } from '../../../app/ui/late-words';
import { ReasonField, reasonToSend, useChangeReasons } from './change-reasons';
import { Amounts } from '../../../components/Amounts';
import { WideTable } from '../../../app/ui/PhoneRows';
import { RetailRefused } from '../switched-off';
import { Reach } from '../../../offline/not-the-internet';

// One credit buyer's account (customer_accounts capability, ADR-033, issue #196): the limit and the terms, what is owed,
// the payments taken, and the statement; Record payment opens the page that takes one (customer-payment.tsx, issue #1510). A seller
// opens the account from Customers who owe or Credit control; the limit and terms are set only with retail.credit.manage, a reversal needs retail.sale.void. The server decides every one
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
  const typed = useTypedBox();
  const badLimit = accountProblem({ ...form, terms: '' }) !== null;
  const badTerms = accountProblem({ ...form, limit: '' }) !== null;
  const said = useLateWords(typed, problem, badLimit ? /^credit-limit$/ : /^credit-terms$/);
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
          {...typed.on}
          onSubmit={(e) => {
            e.preventDefault();
            if (!problem && !busy && !held) void save();
          }}
        >
          <label htmlFor="credit-limit">Credit limit (leave empty for no limit)</label>
          <MoneyAmountInput id="credit-limit" value={form.limit} onChange={(v) => setForm({ ...form, limit: v })} aria-invalid={said !== null && badLimit} data-needed={badLimit || undefined} />
          <label htmlFor="credit-terms">Payment terms in days (leave empty for none)</label>
          <input id="credit-terms" inputMode="numeric" value={form.terms} onChange={(e) => setForm({ ...form, terms: e.target.value })} aria-invalid={said !== null && badTerms} data-needed={badTerms || undefined} />
          <Hint full>A credit sale to this buyer is refused above the limit unless someone who may override gives a reason. The terms set the date a sale falls due.</Hint>
          {said && <p role="alert" className="rt-flag"><Amounts>{said}</Amounts></p>}
          {edit.refused && !edit.refused.fresh && <ChangedMeanwhile name={account.name ?? 'this account'} refused={edit.refused} />}
          {clash.notice(account.name ?? 'this account', form, (key, value) => setForm((f) => ({ ...f, [key]: value })))}
          <p className="cluster">
            <BusyButton id="credit-save" busy={busy ?? false} type="submit" disabled={held} notReady={problem !== null}>Save</BusyButton>
            {held && <HeldNote id="credit" />}
            <button type="button" className="btn-ghost" onClick={edit.close}>Cancel</button>
          </p>
        </form>
      )}
      <Problem error={error} />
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
          {r.status !== 'reversed' && waiting?.(r.id) && <p className="hint" data-testid="reversal-waiting">{waiting(r.id) === 'sent' ? 'The reversal is sent. The payments are being loaded again.' : <Reach>Reversal saved on this phone. It is sent when the phone is back online.</Reach>}</p>}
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
      <p className="hint">From {showDate(statement.from)} to {showDate(statement.to)}</p>
      <WideTable label="Statement" rows={[
        { key: 'opening', title: 'Opening balance', amount: money(statement.opening_minor ?? 0) },
        ...lines.map((l, i) => ({
          key: `${l.kind}-${l.reference}-${i}`,
          title: kindWords(l.kind),
          note: <>{showDate(l.date)}{l.reference && <>, <span className="nowrap">{l.reference}</span></>}{l.method ? `, ${methodWords(l.method)}` : ''}</>,
          amount: l.debit_minor ? `${money(l.debit_minor)} owed` : l.credit_minor ? `${money(l.credit_minor)} paid` : undefined,
          state: `Balance ${money(l.balance_minor ?? 0)}`,
        })),
      ]} total={{ key: 'closing', title: 'Closing balance', amount: money(statement.closing_minor ?? 0) }}>
        <table aria-label="Statement">
          <thead>
            <tr><th>Date</th><th>What</th><th className="num">Owed</th><th className="num">Paid</th><th className="num">Balance</th></tr>
          </thead>
          <tbody>
            <tr className="row-total"><td colSpan={4}><strong>Opening balance</strong></td><td className="num">{money(statement.opening_minor ?? 0)}</td></tr>
            {lines.map((l, i) => (
              <tr key={`${l.kind}-${l.reference}-${i}`}>
                <td>{showDate(l.date)}</td>
                <td>{kindWords(l.kind)}<br /><span className="hint">{l.reference}{l.method ? `, ${methodWords(l.method)}` : ''}</span></td>
                <td className="num">{l.debit_minor ? money(l.debit_minor) : ''}</td>
                <td className="num">{l.credit_minor ? money(l.credit_minor) : ''}</td>
                <td className="num">{money(l.balance_minor ?? 0)}</td>
              </tr>
            ))}
            <tr className="row-total"><td colSpan={4}><strong>Closing balance</strong></td><td className="num"><strong><Amounts>{money(statement.closing_minor ?? 0)}</Amounts></strong></td></tr>
          </tbody>
        </table>
      </WideTable>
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
  const { me } = useStaff();
  const { customerId } = route.useParams();
  return <AccountScreen customerId={customerId} me={me} />;
}

export function AccountScreen({ customerId, me }: { customerId: string; me: ReturnType<typeof useStaff>['me'] }) {
  const queryClient = useQueryClient();
  const { show, toast } = useToast();
  const allowed = canOpenAccount(me);
  const range = defaultStatementRange();
  const [from, setFrom] = useState(range.from);
  const [to, setTo] = useState(range.to);
  // One key per receipt: a failed reversal of one receipt must not give the next receipt the same key on another path.
  const reverseKeys = useRef(reversalKeys(newIdempotencyKey));
  // Issue #1055 (ADR-152): offline, or when the network drops, a reversal is kept on the phone and sent once online, under its own key.
  const reverseEntries = useEntrySave();
  // What waits on this phone for this buyer (review of #1057): a reversal kept is not offered again, and payments kept are
  // said under what is owed, since the balance the phone shows is the one it last loaded.
  const outbox = useOutbox();
  // A refused entry is not waiting (third review of #1057): it shows in the bar with Fix, and is not counted here.
  // Kept, or sent and not in the list of payments yet: it is not offered again.
  const reversalWaits = (id: string | undefined) => {
    const found = notInRead(outbox, payments).find((i) => i.entry?.kind === 'payment-reversal' && i.entry.path === `/api/v1/retail/customers/${customerId}/payments/${id ?? ''}/reverse`);
    return found && (found.state === 'sent' ? 'sent' as const : 'kept' as const);
  };
  const account = useQuery({ queryKey: ['retail', 'account', customerId], queryFn: () => retail.customerAccount(customerId), enabled: allowed });
  const balance = useQuery({ queryKey: ['retail', 'account-balance', customerId], queryFn: () => retail.customerBalance(customerId), enabled: allowed });
  const owing = balance.data?.open_sales ?? [];
  const ids = owing.map((s) => s.sale_id);
  const keptPayments = keptForCustomer(keptEntries(outbox), customerId, ids);
  const sentPayments = keptForCustomer(notInRead(outbox, balance), customerId, ids) - keptPayments;
  const payments = useInfiniteQuery({
    queryKey: ['retail', 'account-payments', customerId],
    queryFn: ({ pageParam }) => retail.listAccountPayments(customerId, pageParam ? { cursor: pageParam } : undefined),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: allowed,
  });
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
    meta: { what: `The credit limit and terms of ${account.data?.name ?? 'the customer'}` },
    mutationFn: ({ form, version }: { form: AccountForm; version: number }) => retail.setCustomerAccount(customerId, version, accountRequest(form)),
    onSuccess: () => done('Credit limit and terms saved'),
    onError: (error) => reloadIfStale(error, queryClient),
  });
  const reverse = useMutation({
    meta: { what: (v: { receipt: AccountPayment }) => `The reversal of ${v.receipt.receipt_no ? `receipt ${v.receipt.receipt_no}` : 'the payment'}`, key: (v: { receipt: AccountPayment; reason: string }) => reverseKeys.current.keyFor(v.receipt.id ?? '', v.reason) },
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
      {keptPayments > 0 && <p className="hint" data-testid="payments-waiting"><Amounts>{money(keptPayments)}</Amounts> of payments from this buyer is saved on this phone and not sent yet. What they owe above is as last loaded.</p>}
      {sentPayments > 0 && <SentNotRead minor={sentPayments} />}
      <RecordPaymentLink customerId={customerId} name={account.data?.name} owed={balance.data?.balance_minor ?? 0} payable={owing.some((s) => canPay(me, s))} main tour="account-pay" />
      <section aria-label="Payments taken" data-tour="account-payments">
        <h2>Payments taken</h2>
        {reverseEntries.offlineMode && <p className="hint" data-testid="reverse-offline-before"><Reach>{REVERSE_OFFLINE_BEFORE}</Reach></p>}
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
