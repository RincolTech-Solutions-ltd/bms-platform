import { HowPaid } from '../../../app/ui/HowPaid';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { type ReceiptStatusFilter, type UnallocatedReceipt, receipts } from '../../../api/payments';
import { businessToday, businessZone, showWhen } from '../../../api/business-day';
import { PageTitle } from '../../../app/ui/PageFrame';
import { BusyButton } from '../../../app/ui/BusyButton';
import { NoAccess } from '../../../app/ui/EmptyState';
import { Hint } from '../../../app/ui/Hint';
import { useLateWords, useTypedBox } from '../../../app/ui/late-words';
import { money } from '../lending/loan-state';
import { GroupedCards, useCategoryGroups } from '../retail/category-groups';
import { monthLabel } from '../retail/cash-state';
import { useStaff } from '../context';
import {
  ALLOCATE_PURPOSES,
  REFUND_METHODS,
  STATUS_FILTERS,
  canAskAllocate,
  reasonProblem,
  referenceProblem,
  refusalWords,
  showUnallocated,
  subjectProblem,
} from './state';
import { Amounts } from '../../../components/Amounts';

// "Unallocated payments" (extras slice A5, issue #224; FR-PAY-04): money the payment provider confirmed that the loan or account would
// not take. A cashier asks to put it on a loan or savings account, or records that it was sent back; nothing moves until a second
// person approves it in the approvals inbox. Every identifier and reference on screen is the business's own; the payer's phone number is
// never part of the answer.

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

type Action = 'allocate' | 'refund';

/**
 * The business day a receipt came into the queue (issue #941). The months follow it because the server pages by it
 * (`ReceiptStore.page`: ORDER BY created_at, id), so only the last month can still grow with the next page.
 */
export function receiptDay(r: UnallocatedReceipt): string {
  const d = new Date(r.created_at ?? '');
  return Number.isNaN(d.getTime()) ? '' : businessToday(d, businessZone());
}

/** How much a month holds, one total per currency, so amounts in different currencies are never added together. */
export function monthTotal(rows: UnallocatedReceipt[]): string {
  const sums = new Map<string, number>();
  for (const r of rows) sums.set(r.currency ?? '', (sums.get(r.currency ?? '') ?? 0) + (r.amount_minor ?? 0));
  return [...sums].map(([currency, minor]) => money(minor, currency || undefined)).join(' and ');
}

/** The words of the empty list: where a payment comes from when nothing waits, else how to see the rest (rule 3). */
export const emptyWords = (status: ReceiptStatusFilter) =>
  status === 'open'
    ? 'Nothing is waiting. A payment comes here when a member pays by mobile money or card and the loan or account it was meant for will not take it.'
    : 'None of these yet. Choose another under Show above.';

export function ReceiptActionForm({ receipt, action, onDone, onCancel }: { receipt: UnallocatedReceipt; action: Action; onDone: () => void; onCancel: () => void }) {
  const [purpose, setPurpose] = useState(ALLOCATE_PURPOSES[0]?.value ?? '');
  const [subject, setSubject] = useState('');
  const [method, setMethod] = useState(REFUND_METHODS[0]?.value ?? '');
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  // One key per form: a second click or a retry asks for the same thing once.
  const key = useRef(`ur-${receipt.id}-${action}-${Math.random().toString(36).slice(2)}`);
  // A second click before the screen has redrawn must not send a second request (the key would make it harmless, but not silent).
  const sending = useRef(false);
  const send = () =>
    action === 'allocate'
      ? receipts.allocate(receipt.id ?? '', purpose, subject.trim(), reason.trim(), key.current)
      : receipts.refund(receipt.id ?? '', method, reference.trim(), reason.trim(), key.current);
  const ask = useMutation({
    mutationFn: async () => {
      if (sending.current) return null;
      sending.current = true;
      try {
        return await send();
      } finally {
        sending.current = false;
      }
    },
    onSuccess: (outcome) => {
      if (outcome) onDone();
    },
    meta: { success: 'Asked for approval', what: `The request to ${action === 'allocate' ? 'use' : 'refund'} the payment${receipt.amount_minor != null ? ` of ${money(receipt.amount_minor, receipt.currency)}` : ''}`, key: () => key.current },
  });
  const typed = useTypedBox();
  const subjectSaid = useLateWords(typed, subject === '' ? null : subjectProblem(subject), /^subject-/);
  const referenceSaid = useLateWords(typed, reference === '' ? null : referenceProblem(reference), /^reference-/);
  const reasonSaid = useLateWords(typed, reason === '' ? null : reasonProblem(reason), /^reason-/);
  const problems = [action === 'allocate' ? subjectProblem(subject) : referenceProblem(reference), reasonProblem(reason)];
  const ready = problems.every((p) => p === null);
  return (
    <form
      className="stack"
      aria-label={action === 'allocate' ? 'Put this payment on a loan or account' : 'Record that this payment was sent back'}
      {...typed.on}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !ask.isPending) ask.mutate();
      }}
    >
      {action === 'allocate' ? (
        <>
          <label htmlFor={`purpose-${receipt.id}`}>It is</label>
          <select id={`purpose-${receipt.id}`} value={purpose} onChange={(e) => setPurpose(e.target.value)}>
            {ALLOCATE_PURPOSES.map((p) => (
              <option key={p.value} value={p.value}>{p.label}</option>
            ))}
          </select>
          <label htmlFor={`subject-${receipt.id}`}>Loan or savings account identifier</label>
          <input id={`subject-${receipt.id}`} value={subject} onChange={(e) => setSubject(e.target.value)} autoComplete="off" spellCheck={false} aria-invalid={subjectSaid !== null} data-needed={subjectProblem(subject) !== null || undefined} />
          {subjectSaid && <p role="alert" className="field-error">{subjectSaid}</p>}
        </>
      ) : (
        <>
          <HowPaid id={`method-${receipt.id}`} label="How did it go back?" ways={REFUND_METHODS} value={method} onChange={setMethod} />
          <label htmlFor={`reference-${receipt.id}`}>Your reference for the refund</label>
          <input id={`reference-${receipt.id}`} value={reference} onChange={(e) => setReference(e.target.value)} autoComplete="off" spellCheck={false} aria-invalid={referenceSaid !== null} data-needed={referenceProblem(reference) !== null || undefined} />
          {referenceSaid && <p role="alert" className="field-error">{referenceSaid}</p>}
          <Hint full>The system does not send the money. Send it first, then record it here; a second person checks the record.</Hint>
        </>
      )}
      <label htmlFor={`reason-${receipt.id}`}>Why</label>
      <textarea id={`reason-${receipt.id}`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={2} aria-invalid={reasonSaid !== null} data-needed={reasonProblem(reason) !== null || undefined} />
      {reasonSaid && <p role="alert" className="field-error">{reasonSaid}</p>}
      {ask.error && <p role="alert" className="alert alert-danger">{messageOf(ask.error)}</p>}
      <p className="cluster">
        <BusyButton type="submit" className="rt-primary" busy={ask.isPending} notReady={!ready}>Ask for approval</BusyButton>
        <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
      </p>
    </form>
  );
}

// One form at a time (issue #941): the page holds which receipt and which action is open, so opening a second closes the first
// and its Ask for approval stays the one brand button of the view; the row buttons are plain.
function Row({ receipt, canAsk, action, setAction, onAsked }: { receipt: UnallocatedReceipt; canAsk: boolean; action: Action | null; setAction: (a: Action | null) => void; onAsked: () => void }) {
  const waiting = receipt.pending_requests ?? [];
  return (
    <li className="rt-card stack" data-testid="receipt">
      <h3>
        <Amounts>{money(receipt.amount_minor, receipt.currency)}</Amounts> <span className="hint">paid {showWhen(receipt.paid_at)}</span>
      </h3>
      <p>{refusalWords(receipt.refusal_code)}.</p>
      <dl className="facts">
        <dt>Payment code</dt>
        <dd>{receipt.confirmation_code ?? 'None'}</dd>
        <dt>Paid by</dt>
        <dd>{receipt.reported_method ?? 'Not given'}</dd>
        <dt>Our reference</dt>
        <dd>{receipt.order_reference}</dd>
        <dt>Meant for</dt>
        <dd>{receipt.intended_subject?.purpose === 'lending.savings_deposit' ? 'A savings account' : 'A loan'} ({receipt.intended_subject?.subject_id})</dd>
      </dl>
      {receipt.status === 'allocated' && receipt.allocation && <p className="badge badge-success">Put on {receipt.allocation.subject_type === 'loan' ? 'a loan' : 'a savings account'}</p>}
      {receipt.status === 'refunded' && receipt.refund && <p className="badge">Sent back, reference {receipt.refund.reference}</p>}
      {receipt.status === 'reversed' && <p className="badge">Reversed by the payment provider</p>}
      {receipt.note && <p className="hint">Reason given: {receipt.note}</p>}
      {waiting.length > 0 && (
        <p role="note" className="alert alert-warning">
          {waiting.length === 1 ? 'A request for this payment is waiting' : 'Requests for this payment are waiting'} for a second person in the approvals inbox.
        </p>
      )}
      {receipt.status === 'open' && canAsk && action === null && (
        <p className="cluster">
          <button type="button" onClick={() => setAction('allocate')}>Put on a loan or account</button>
          <button type="button" className="btn-ghost" onClick={() => setAction('refund')}>Record a refund</button>
        </p>
      )}
      {action && (
        <ReceiptActionForm
          receipt={receipt}
          action={action}
          onCancel={() => setAction(null)}
          onDone={() => {
            setAction(null);
            onAsked();
          }}
        />
      )}
    </li>
  );
}

export function UnallocatedPage() {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<ReceiptStatusFilter>('open');
  const [asked, setAsked] = useState(false);
  const [open, setOpen] = useState<{ id: string; action: Action } | null>(null);
  const allowed = showUnallocated(me);
  // The server pages the queue (50 at a time, oldest first, `next_cursor`); Show more asks for the next page (issue #941, rule 1).
  const query = useInfiniteQuery({ queryKey: ['payments', 'unallocated', status], queryFn: ({ pageParam }) => receipts.list(status, pageParam || undefined), initialPageParam: '', getNextPageParam: (last) => last.next_cursor || undefined, enabled: allowed });
  const items = query.data?.pages.flatMap((p) => p.items ?? []) ?? [];
  // One header per month with how many and how much (rule 1), open while the loaded list is short; the last says "so far" while more exist.
  const months = useCategoryGroups({ screen: 'unallocated', items, categoryOf: (r) => monthLabel(receiptDay(r)) || 'No date', subtotalOf: monthTotal, resetKey: status, searching: false, keepOrder: true, noun: ['payment', 'payments'], more: query.hasNextPage });
  if (!allowed) {
    return (
      <main className="rt ln">
        <PageTitle title="Unallocated payments" />
        <NoAccess />
      </main>
    );
  }
  return (
    <main className="rt ln stack">
      <PageTitle title="Unallocated payments" />
      <p data-tour="unallocated-intro">
        Money your members paid by mobile money or card that the loan or account would not take. It is safe in your own payment account. Put it where it belongs, or record that it
        was sent back. Either way a second person approves it before anything changes.
      </p>
      <label htmlFor="receipt-status">Show</label>
      <select
        id="receipt-status"
        data-tour="unallocated-filter"
        value={status}
        onChange={(e) => {
          setStatus(e.target.value as ReceiptStatusFilter);
          setOpen(null);
        }}
      >
        {STATUS_FILTERS.map((f) => (
          <option key={f.value} value={f.value}>{f.label}</option>
        ))}
      </select>
      {asked && <p role="status" className="alert alert-success">Asked. A second person now decides it in the approvals inbox.</p>}
      {query.error && <p role="alert" className="alert alert-danger">{messageOf(query.error)}</p>}
      {!query.data && !query.error && <p className="loading">Loading</p>}
      {query.data && items.length === 0 && <p className="empty-state">{emptyWords(status)}</p>}
      <div className="stack" data-tour="unallocated-list">
        {items.length > 0 && (
          <GroupedCards
            state={months}
            renderItem={(r) => (
              <Row
                key={r.id}
                receipt={r}
                canAsk={canAskAllocate(me)}
                action={open && open.id === r.id ? open.action : null}
                setAction={(action) => setOpen(action ? { id: r.id ?? '', action } : null)}
                onAsked={() => {
                  setOpen(null);
                  setAsked(true);
                  void queryClient.invalidateQueries({ queryKey: ['payments', 'unallocated'] });
                }}
              />
            )}
          />
        )}
        {query.hasNextPage && (
          <p>
            <BusyButton type="button" busy={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
              Show more
            </BusyButton>
          </p>
        )}
      </div>
    </main>
  );
}

export const Route = createLazyRoute('/staff/payments/unallocated')({ component: UnallocatedPage });
