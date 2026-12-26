import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { PageTitle } from '../../../app/ui/PageFrame';
import { ExportButton } from '../../../app/ui/ExportButton';
import { NoResults, SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { retail, type SupplierPayment } from '../../../api/retail';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { SkeletonList } from '../../../components/states';
import { useOptionalStaff, useStaff } from '../context';
import { PAYABLE_MANAGE, canUse, holdsAt } from './permissions';
import { methodWords } from './payables-state';
import { Facts, MoreButton, ReasonPanel, StatusBadge, SupplierOwed, useActionKeys, useCursorList } from './purchasing-ui';
import { showDate } from './transfers';
import { WORDS } from '../../../app/glossary';
import { Gate, Problem, Money, useBranchName, useIsPhone, useToast } from './ui';
import { AddButton, BranchLink, ScreenLink } from './screen-link';
import { ListFoot, ListPending, RecordHeader, RecordLines, chipsFor } from './phone-list';
import { Hint } from '../../../app/ui/Hint';
import { RetailRefused } from '../switched-off';

// Supplier payments (the purchasing capability, ADR-033, issue #198): the money paid to suppliers, newest first, and one payment with
// what it cleared. A payment pays supplier invoices and credit restocks (stock bought on credit in Restock), oldest first or as
// chosen. A payment is undone as a whole by reversing it, with a reason.

const PAYMENT_STATUS: Record<string, string> = { posted: 'Paid', reversed: 'Reversed' };

export function PaymentRow({ row, branchName }: { row: SupplierPayment; branchName?: string }) {
  return (
    <li className="rt-card" data-testid={`payment-${row.payment_no}`}>
      <p>
        <strong>{row.payment_no}</strong> <StatusBadge words={PAYMENT_STATUS[row.status ?? ''] ?? (row.status ?? '')} warn={row.status === 'reversed'} />
        <br />
        {row.supplier_name}, {showDate(row.paid_on)}, <strong><Money minor={row.amount_minor ?? 0} /></strong>
      </p>
      <p className="hint">
        By {methodWords(row.method).toLowerCase()}{row.reference ? `, reference ${row.reference}` : ''}{branchName ? <>, from <BranchLink branchId={row.branch_id}>{branchName}</BranchLink></> : ''}.
      </p>
      <p>
        <Link className="btn-sm" to="/staff/retail/supplier-payments/$paymentId" params={{ paymentId: row.id ?? '' }} aria-label={`Open supplier payment ${row.payment_no}`}>Open</Link>
      </p>
    </li>
  );
}

export function SupplierPaymentsPage() {
  const search = useLiveSearch();
  const query = search.term;
  const nameOf = useBranchName();
  const [status, setStatus] = useState('');
  const list = useCursorList(['retail', 'supplier-payments', query, status], (cursor, signal) => retail.listSupplierPayments({ query, status, cursor, signal }));
  const phone = useIsPhone();
  const help = 'Money paid to suppliers. A payment clears the oldest supplier invoices and stock bought on credit first, unless you choose what it pays.';
  const exporting = <ExportButton exportKey="retail.export.supplier_payments" what="the payments on screen" params={{ q: query || undefined, status: status || undefined }} />;
  const add = <AddButton screen="supplierPayments" to="/staff/retail/supplier-payments/new" label="Pay a supplier" tour="payments-new" />;
  if (phone) {
    const heads: [string, string, string] = [WORDS.paidHow, 'Paid on', 'Amount'];
    return (
      <Gate screen="supplierPayments" title="Supplier payments">
        <RecordHeader
          id="search-payments" label="Search by payment number, reference or supplier" nouns={['payment', 'payments']} search={search} fetching={list.finding} count={list.query.data ? list.rows.length : undefined} more={list.query.hasNextPage}
          chips={chipsFor([{ value: 'posted', label: 'Paid' }, { value: 'reversed', label: 'Reversed' }], status, '', setStatus)} heads={heads} tour="payments-search"
        />
        {exporting}
        {list.query.isPending && <ListPending paused={list.query.fetchStatus === 'paused'} />}
        <Problem error={list.query.error} />
        {list.query.data && list.rows.length === 0 && (query ? <NoResults term={query} onClear={search.clear} noun="payments" /> : <p className="empty-state">{status ? 'No payments like that. Tap the chip to see every payment.' : 'No payments to suppliers yet. Add the first one with Pay a supplier.'}</p>)}
        <div data-tour="payments-list">
          <SearchResults fetching={list.finding}>
            <RecordLines
              label="Supplier payments" heads={heads} to={(id) => ({ to: '/staff/retail/supplier-payments/$paymentId', params: { paymentId: id } })}
              lines={list.rows.map((p) => ({
                id: p.id ?? '', name: p.supplier_name, note: p.payment_no ?? '', more: [p.reference && `reference ${p.reference}`, nameOf(p.branch_id)].filter(Boolean).join(', '), first: methodWords(p.method), second: showDate(p.paid_on), amount: p.amount_minor ?? 0,
                warning: p.status === 'reversed' ? 'Reversed' : undefined,
              }))}
            />
          </SearchResults>
        </div>
        <MoreButton list={list} noun="payments" />
        <ListFoot>
          <Hint full tour="payments-help">{help}</Hint>
          <ScreenLink screen="supplierPayables" to="/staff/retail/supplier-payables">{WORDS.whatIOweSuppliers}</ScreenLink>
        </ListFoot>
        {add}
      </Gate>
    );
  }
  return (
    <Gate screen="supplierPayments" title="Supplier payments">
      <Hint tour="payments-help">{help}</Hint>
      <p className="cluster">
        <Link className="btn-sm" to="/staff/retail/supplier-payables">{WORDS.whatIOweSuppliers}</Link>
      </p>
      {list.query.isPending && <p className="loading">Loading</p>}
      <Problem error={list.query.error} />
      <div data-tour="payments-search">
        <SearchBox id="search-payments" label="Search by payment number, reference or supplier" search={search} fetching={list.finding} count={list.query.data ? list.rows.length : undefined} more={list.query.hasNextPage} />
        <label htmlFor="payments-status">Show</label>
        <select id="payments-status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All payments</option>
          <option value="posted">Paid</option>
          <option value="reversed">Reversed</option>
        </select>
      </div>
      {/* Issue #1317 (ADR-196): every payment under the search and the status on screen; the search is kept masked. */}
      {exporting}
      {list.query.data && list.rows.length === 0 && (query ? <NoResults term={query} onClear={search.clear} noun="payments" /> : <p className="empty-state">No payments to suppliers yet. Record one with Pay a supplier.</p>)}
      <div data-tour="payments-list">
        <SearchResults fetching={list.finding}>
          <ul style={{ listStyle: 'none', padding: 0 }}>
            {list.rows.map((r) => <PaymentRow key={r.id} row={r} branchName={nameOf(r.branch_id)} />)}
          </ul>
        </SearchResults>
      </div>
      <MoreButton list={list} noun="payments" />
      {add}
    </Gate>
  );
}

/** One payment: facts and what it cleared, invoice by invoice. */
export function SupplierPaymentView({ payment, nameOf, payable }: { payment: SupplierPayment; nameOf: (branchId: string | undefined) => string; payable?: boolean }) {
  // What was paid while purchase orders were on keeps its number; its page is switched off with them (issue #1412).
  const me = useOptionalStaff()?.me;
  const openBills = !me || canUse(me, 'supplierBills');
  return (
    <section aria-label="Supplier payment" data-testid="supplier-payment" data-tour="payment-summary">
      <h2>{payment.payment_no} <StatusBadge words={PAYMENT_STATUS[payment.status ?? ''] ?? (payment.status ?? '')} warn={payment.status === 'reversed'} /></h2>
      <Facts
        rows={[
          ['Supplier', <SupplierOwed key="s" id={payment.supplier_id} name={payment.supplier_name} payable={payable} />],
          ['Paid on', showDate(payment.paid_on)],
          ['Amount', <Money key="a" minor={payment.amount_minor ?? 0} />],
          [WORDS.paidHow, methodWords(payment.method)],
          ['From the till or bank of', <BranchLink key="b" branchId={payment.branch_id}>{nameOf(payment.branch_id)}</BranchLink>],
          ['What it paid', payment.allocation === 'manual' ? 'What was chosen' : 'The oldest first'],
          ...(payment.reference ? [['Reference', payment.reference] as [string, string]] : []),
          ...(payment.note ? [['Note', payment.note] as [string, string]] : []),
          ...(payment.status === 'reversed' ? [['Reversed because', payment.reverse_reason ?? ''] as [string, string]] : []),
        ]}
      />
      <div className="table-wrap" tabIndex={0} data-tour="payment-allocations">
        <table>
          <thead>
            <tr><th>Paid</th><th>Supplier&apos;s invoice</th><th className="num">Amount</th></tr>
          </thead>
          <tbody>
            {(payment.allocations ?? []).map((a, i) => (
              <tr key={a.bill_id ?? a.purchase_id ?? i}>
                <td>
                  {a.bill_id && !openBills ? a.bill_no : a.bill_id ? (
                    <Link to="/staff/retail/supplier-bills/$billId" params={{ billId: a.bill_id }}>{a.bill_no}</Link>
                  ) : (
                    <>Stock bought on credit {a.purchase_no}</>
                  )}
                </td>
                <td>{a.supplier_ref ?? ''}</td>
                <td className="num"><Money minor={a.amount_minor ?? 0} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const route = getRouteApi('/staff/retail/supplier-payments/$paymentId');

export function SupplierPaymentPage() {
  const { paymentId } = route.useParams();
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const { show, toast } = useToast();
  const nameOf = useBranchName();
  const keys = useActionKeys();
  const allowed = canUse(me, 'supplierPayments');
  const payment = useQuery({ queryKey: ['retail', 'supplier-payment', paymentId], queryFn: () => retail.getSupplierPayment(paymentId), enabled: allowed });
  useCrumbLabel(payment.data?.payment_no);
  const reversed = useMutation({
    meta: { what: `The reversal of ${payment.data?.payment_no ? `payment ${payment.data.payment_no}` : 'the payment'}`, key: (reason: string) => keys.keyFor(paymentId, reason) },
    mutationFn: (reason: string) => retail.reverseSupplierPayment(paymentId, reason, keys.keyFor(paymentId, reason)),
    onSuccess: (p) => {
      keys.done(paymentId);
      show(`Reversed ${p.payment_no ?? 'the payment'}. What it paid is owed again.`, 'success');
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
  });
  if (!allowed) return <RetailRefused title="Supplier payment" screen="supplierPayments" />;
  const p = payment.data;
  return (
    <main className="rt">
      <PageTitle title={p?.payment_no ?? 'Supplier payment'} />
      {payment.isPending && <SkeletonList label="Loading the payment" />}
      <Problem error={payment.error} />
      {p && <SupplierPaymentView payment={p} nameOf={nameOf} payable />}
      {p && p.status === 'posted' && holdsAt(me, PAYABLE_MANAGE, p.branch_id) && (
        <div data-tour="payment-reverse">
        <ReasonPanel
          openLabel="Reverse this payment"
          question="Why is it reversed?"
          hint="The whole payment is undone: the money goes back to the till or bank, and the invoices it paid are owed again."
          confirmLabel="Reverse the payment"
          busy={reversed.isPending}
          error={reversed.error}
          onSubmit={(reason) => reversed.mutate(reason)}
        />
        </div>
      )}
      {toast}
    </main>
  );
}

export const Route = createLazyRoute('/staff/retail/supplier-payments')({ component: SupplierPaymentsPage });
export const DetailRoute = createLazyRoute('/staff/retail/supplier-payments/$paymentId')({ component: SupplierPaymentPage });
