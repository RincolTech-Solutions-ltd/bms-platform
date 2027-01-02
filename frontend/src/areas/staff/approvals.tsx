import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useOnline } from '../../offline/offline-context';
import { NeedsInternet } from '../../offline/keep-entry';
import { Link, createLazyRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { showWhen } from '../../api/business-day';
import { type Approval, api, getApproval, listClosedApprovals, listPendingApprovals, problemOf } from '../../api/client';
import { branchFilter } from '../../auth/branch';
import { formatMinor } from '../../components/money';
import { EmptyState, SkeletonList } from '../../components/states';
import { useOptionalStaff, useStaff } from './context';
import { PageTitle } from '../../app/ui/PageFrame';
import { BusyButton } from '../../app/ui/BusyButton';
import { useCollateralApi, useMembersApi } from '../../api/lending-context';
import { showCollateral } from './lending/member-permissions';
import { showLending } from './lending/permissions';
import { custodyWords, typeWords } from './lending/collateral-state';
import { money as lendingMoney } from './lending/loan-state';
import { Hint } from '../../app/ui/Hint';
import { Amounts } from '../../components/Amounts';
import { hashId, useHashSection } from '../../app/ui/useHashSection';
import { canUse } from './retail/permissions';
import { requestAnchor } from './retail/ui';

// The approvals inbox (FR-APR-05, FR-APR-06): pending requests the user may decide or made, in
// the active branch. Approve executes the action at once; reject needs a note. The maker sees
// their own requests and may cancel them, but never decide them (FR-APR-02).

/** Each action in words, as the checker decides it (issue #343): the action type stays only for one this screen does not know. */
export const ACTION_WORDS: Record<string, string> = {
  retail_sale_void: 'Delete a sale',
  retail_stock_correction: 'Correct a stock quantity',
  retail_expense: 'Record an expense',
  retail_sale_return: 'Take goods back from a customer',
  retail_sale_return_void: 'Void a customer return',
  retail_sale_write_off: 'Write off what a buyer owes',
  retail_purchase_order: 'Send a purchase order',
  loan_disbursement: 'Pay out a loan',
  loan_write_off: 'Write off a loan',
  loan_bring_in: 'Bring in a loan from the paper register',
  loan_bring_in_reversal: 'Undo a loan brought in',
  loan_renewal: 'Renew a loan',
  repayment_reversal: 'Reverse a repayment',
  charge_waiver: 'Waive a penalty, fee or interest',
  savings_withdrawal: 'Pay out savings',
  savings_reversal: 'Reverse a savings entry',
  investment_funding: 'Take in an investment',
  investment_early_withdrawal: 'Pay out an investment early',
  investment_reversal: 'Reverse an investment entry',
  collateral_release: 'Give collateral back',
  unallocated_allocation: 'Use a held payment',
  unallocated_refund: 'Refund a held payment',
  statement_fee: 'Record a provider fee',
  statement_line_outside: 'Mark a statement line as not ours',
  gateway_payment_reversal: 'Reverse a payment',
  import_commit: 'Import data',
};

/**
 * What a request is, in words a checker can decide on. A collateral release names the item, what it is worth and where it is now, read
 * from the item itself, and the member and who collects it (issue #289): the list carries no payload, so the row reads the request and
 * the member too, and leaves out what it may not read. Other types keep their identifier until their screen gives them words.
 */
export function What({ item }: { item: Approval }) {
  const api = useCollateralApi();
  const members = useMembersApi();
  const tenantCurrency = useOptionalStaff()?.me.tenant_currency;
  const release = item.action_type === 'collateral_release';
  const detail = useQuery({ queryKey: ['collateral', 'one', item.subject_id], queryFn: () => api.get(item.subject_id ?? ''), enabled: release && !!item.subject_id, retry: false });
  const request = useQuery({ queryKey: ['approvals', 'one', item.id], queryFn: () => getApproval(item.id ?? ''), enabled: release && !!item.id, retry: false });
  const memberId = detail.data?.item?.member_id;
  const member = useQuery({ queryKey: ['members', 'one', memberId], queryFn: () => members.get(memberId ?? ''), enabled: release && !!memberId, retry: false });
  if (!release) return <>{ACTION_WORDS[item.action_type ?? ''] ?? item.action_type}</>;
  const c = detail.data?.item;
  const payload: Record<string, unknown> = request.data?.payload ?? {};
  const collectedBy = typeof payload.collected_by === 'string' ? payload.collected_by : undefined;
  const note = typeof payload.note === 'string' ? payload.note : undefined;
  return (
    <>
      <strong>Give collateral back</strong>
      {c ? (
        <span className="hint">
          {' '}{typeWords(c.collateral_type)}: {c.description}. Worth about <Amounts>{lendingMoney(c.collateral_value_minor ?? c.estimated_value_minor, c.currency ?? tenantCurrency)}</Amounts>. Now: {custodyWords(c.custody_status)}.
        </span>
      ) : detail.isError ? <span className="hint"> The item could not be loaded here. Open the collateral register to see it before you decide.</span> : null}
      {member.data?.full_name && <span className="hint"> Member: {member.data.full_name}.</span>}
      {collectedBy && <span className="hint"> Collected by {collectedBy}.</span>}
      {request.isError && <span className="hint"> Who collects it could not be loaded. Open the request before you decide.</span>}
      {note && <span className="hint"> Note: {note}</span>}
    </>
  );
}

/** The order a request is about, for whoever may open it; the order then says itself what became of it. */
function OpenOrder({ item }: { item: Approval }) {
  const me = useOptionalStaff()?.me;
  if (item.action_type !== 'retail_purchase_order' || !item.subject_id || !me || !canUse(me, 'purchaseOrders')) return null;
  return <>{' '}<Link className="nowrap" to="/staff/retail/purchase-orders/$orderId" params={{ orderId: item.subject_id }}>Open the order</Link></>;
}

/** What an answered request says, whoever answered it (issue #1835). */
const ANSWERED: Record<string, string> = { approved: 'This request is approved.', rejected: 'This request is rejected.', cancelled: 'This request is cancelled.' };

export function Row({ item, id }: { item: Approval; id: string }) {
  const online = useOnline();
  // No link to a page that would not open: the loan and the item need lending on and the right to read them (issue #1412).
  const me = useOptionalStaff()?.me;
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  // The request ended meanwhile: the sentence stays, and nothing is offered that would be refused (issue #1835). Answered by this very
  // tap whose answer was lost, or by somebody else: then what it is now is said, and never that the decision failed.
  const [over, setOver] = useState(false);
  const [ended, setEnded] = useState<string | null>(null);
  const decide = useMutation({
    mutationFn: async (kind: 'approve' | 'reject' | 'cancel') => {
      const path = { params: { path: { approval_id: id } } };
      let error: unknown;
      if (kind === 'approve') {
        ({ error } = await api.POST('/api/v1/approvals/{approval_id}/approve', {
          ...path,
          body: { note: note || undefined },
        }));
      } else if (kind === 'reject') {
        ({ error } = await api.POST('/api/v1/approvals/{approval_id}/reject', { ...path, body: { note } }));
      } else {
        ({ error } = await api.POST('/api/v1/approvals/{approval_id}/cancel', path));
      }
      if (error) throw error;
    },
    // All is read again: the sale, loan or expense it was about changed too, and would still say it waits (issue #1877).
    onSuccess: () => void queryClient.invalidateQueries(),
    onError: (error) => {
      const problem = problemOf(error);
      if (problem.detail) setMessage(problem.detail);
      if (problem.code === 'subject_changed') return setOver(true);
      void getApproval(id).then((r) => {
        setOver(r.status !== 'pending');
        setEnded(ANSWERED[r.status ?? ''] ?? null);
        if (!problem.detail) setMessage(r.status === 'pending' ? 'No answer came back and this request still waits, so it is not known yet whether it went through. Wait a moment, then try again.' : r.decision_note ?? 'This request is closed.');
      }, () => { if (!problem.detail) setMessage('No answer came back, so it is not known whether this went through. Open Approvals again to see it.'); });
    },
    meta: {
      success: (_: unknown, kind: 'approve' | 'reject' | 'cancel') =>
        kind === 'approve' ? 'Request approved' : kind === 'reject' ? 'Request rejected' : 'Request cancelled', what: (_kind: string) => 'The answer to the request'
    },
  });

  return (
    <tr id={requestAnchor(id)}>
      <td data-label="Action">
        {/* One block, so on a phone a link stands under the words and not in a column beside them. */}
        <div>
          <What item={item} />
          {item.checker_notice && <p className="hint" role="note"><strong>{item.checker_notice}</strong></p>}
          {['loan_bring_in', 'loan_bring_in_reversal', 'charge_waiver', 'loan_renewal'].includes(item.action_type ?? '') && item.subject_id && (!me || showLending(me)) && (
            <>
              {' '}
              <Link to="/staff/lending/loans/$loanId" params={{ loanId: item.subject_id }}>Open the loan</Link>
            </>
          )}
          {item.action_type === 'loan_bring_in' && (
            <Hint full>
              Approving puts this loan from the paper register in the books. No arrears SMS goes to the borrower in the 7 days after it comes in, so the business can speak to them first.
            </Hint>
          )}
          {item.action_type === 'loan_renewal' && (
            <Hint full>
              Approving moves the amount shown, what the borrower still owes on the loan, to a new loan for a new period. No money is paid out.
            </Hint>
          )}
          <OpenOrder item={item} />
          {item.action_type === 'collateral_release' && item.subject_id && (!me || showCollateral(me)) && (
            <>
              {' '}
              <Link to="/staff/lending/collateral/$collateralId" params={{ collateralId: item.subject_id }}>Open the item</Link>
            </>
          )}
        </div>
      </td>
      <td data-label="Amount" className="num">{item.amount_minor != null && item.currency ? formatMinor(item.amount_minor, item.currency) : ''}</td>
      <td data-label="Requested by">{item.requested_by_name ?? item.requested_by}</td>
      <td data-label="Requested at">{showWhen(item.requested_at)}</td>
      <td data-label="Decision" className="cell-stack">
        <div className="decision">
          {/* Issue #1055 (ADR-154, review of #1059): no decision is started offline; the note at the top says why. */}
          {item.can_decide && !over && online && (
            <>
              <input placeholder="Note (required to reject)" aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} />{' '}
              <BusyButton className="btn-primary" busy={decide.isPending && decide.variables === 'approve'} disabled={decide.isPending} onClick={() => decide.mutate('approve')}>
                Approve
              </BusyButton>{' '}
              <BusyButton className="btn-danger" busy={decide.isPending && decide.variables === 'reject'} disabled={decide.isPending || note.trim() === ''} onClick={() => decide.mutate('reject')}>
                Reject
              </BusyButton>
            </>
          )}
          {item.can_cancel && !over && online && (
            <BusyButton busy={decide.isPending && decide.variables === 'cancel'} disabled={decide.isPending} onClick={() => decide.mutate('cancel')}>
              Cancel my request
            </BusyButton>
          )}
          {item.execution_error && <p role="alert" className="alert alert-danger">Last attempt failed: {item.execution_error}</p>}
          {ended ? <p role="status" className="alert alert-info">{ended}</p> : message && <p role="alert" className="alert alert-danger">{message}</p>}
        </div>
      </td>
    </tr>
  );
}

/** The person's own requests that were closed without an answer, newest first. */
export const useClosedRequests = () => useQuery({ queryKey: ['approvals', 'closed'], queryFn: listClosedApprovals });

/** Each request of the person's own that was closed (issue #1835): what happened, and no advice to ask again, since it may be done already. */
export function Closed() {
  const closed = useClosedRequests();
  const items = closed.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <section aria-label="Your requests that were closed">
      <h2>Your requests that were closed</h2>
      <p className="hint">These requests were not carried out.</p>
      <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
        {items.map((item) => (
          <li key={item.id} className="alert alert-info">
            <p>
              <strong>{ACTION_WORDS[item.action_type ?? ''] ?? 'A request'}</strong>
              {item.amount_minor != null && item.currency && <>, <Amounts>{formatMinor(item.amount_minor, item.currency)}</Amounts></>}, {showWhen(item.decided_at)}.{' '}
              {item.decision_note}
              <OpenOrder item={item} />
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The queue needs the right to read approvals. Whoever only asks has a page of their own requests (issue #1850), where an older notice leads too. */
export function Approvals() {
  const { me } = useStaff();
  const mayRead = (me.permissions ?? []).includes('core.approvals.read');
  const navigate = useNavigate();
  // Once, and not with <Navigate>: that one navigates at every redraw, and this page is redrawn for as long as the other one loads.
  useEffect(() => {
    if (!mayRead) void navigate({ to: '/staff/my-requests', hash: hashId(window.location.hash), replace: true });
  }, [mayRead, navigate]);
  return mayRead ? <Queue /> : null;
}

function Queue() {
  const { branch } = useStaff();
  const pending = useQuery({
    queryKey: ['approvals', branch],
    queryFn: () => listPendingApprovals(branchFilter(branch)),
    enabled: branch !== null,
  });
  const listed = pending.data?.items ?? [];
  // A record that waits links to its own request (issue #1811). It may be of another branch than the one in use, or past the first page of the
  // list, so it is then read by itself and stands on top while it waits.
  const hash = typeof window === 'undefined' ? '' : window.location.hash;
  const asked = hash.startsWith(`#${requestAnchor('')}`) ? hashId(hash).slice(requestAnchor('').length) : '';
  const apart = asked !== '' && pending.data !== undefined && !listed.some((i) => i.id === asked);
  const own = useQuery({ queryKey: ['approvals', 'one', asked], queryFn: () => getApproval(asked), enabled: apart, retry: false });
  const items = apart && own.data?.status === 'pending' ? [own.data, ...listed] : listed;
  useHashSection(pending.data !== undefined, 'section');

  return (
    <main>
      <PageTitle title="Approvals" />
      {/* Issue #1055 (ADR-154): an approval stays online, said before anything is decided. */}
      <NeedsInternet what="Approving or rejecting a request" />
      <div data-tour="approvals-list">
      {pending.isPending && <SkeletonList label="Loading approvals" />}
      {pending.isError && <p role="alert" className="alert alert-danger">Could not load approvals.</p>}
      {pending.data && items.length === 0 && <EmptyState title="Nothing waiting.">Requests for your approval appear here.</EmptyState>}
      {items.length > 0 && (
        <div className="table-wrap table-cards" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th>Action</th>
                <th className="num">Amount</th>
                <th data-tour="approvals-who">Requested by</th>
                <th>Requested at</th>
                <th data-tour="approvals-decision">Decision</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => item.id && <Row key={item.id} item={item} id={item.id} />)}
            </tbody>
          </table>
        </div>
      )}
      </div>
      <Closed />
    </main>
  );
}

export const Route = createLazyRoute('/staff/approvals')({ component: Approvals });
