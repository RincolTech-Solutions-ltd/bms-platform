import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { useLoanRequestsApi } from '../../../api/lending-context';
import type { BlockedPhone, LoanRequestListItem, LoanRequestStatus } from '../../../api/loan-requests';
import { BusyButton } from '../../../app/ui/BusyButton';
import { NoAccess } from '../../../app/ui/EmptyState';
import { Segmented } from '../../../app/ui/Segmented';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useStaff } from '../context';
import { Problem } from '../retail/ui';
import { termWords } from './application-state';
import { Amount, ListLoading, RowBody, Rows, joined } from './lender-list';
import { AskLink, useRequestSummary } from './loan-request-link';
import { REQUEST_LISTS, requestPurpose, sentShort } from './loan-request-state';
import { LendingGate } from './loans';
import { showPhone } from './member-state';
import { mayApply } from './permissions';

// Loan requests (issue #1823, ADR-256, FR-ORG-12): what customers sent from the link the business shares, newest first, for whoever takes
// loan applications. A request is not a loan and not a member: it is answered on its own page, by starting the normal application or by
// refusing it. The owner's link is on top, in one row once it is on.

const HEADS = ['Amount', 'How long', 'Sent'];

export function RequestRows({ items, today }: { items: LoanRequestListItem[]; today: string }) {
  return (
    <div className="lr-rows"><Rows heads={HEADS} label="Loan requests" headed tour="loan-request-list">
      {items.map((r) => (
        <li key={r.id}>
          <Link className="ps-line ln-item" to="/staff/lending/requests/$requestId" params={{ requestId: r.id ?? '' }}>
            <RowBody heads={HEADS} row={{
              name: r.full_name, no: requestPurpose(r),
              figures: [<Amount key="amount" minor={r.amount_minor} currency={r.currency} />, termWords(r.term_count, r.term_unit), sentShort(r.last_sent_at, today)],
              note: (r.times_sent ?? 1) > 1 ? `Sent ${r.times_sent} times` : undefined,
            }} />
          </Link>
        </li>
      ))}
    </Rows></div>
  );
}

const BLOCKED_KEY = ['lending', 'loan-requests', 'blocked'] as const;

function BlockedNumbers() {
  const api = useLoanRequestsApi();
  const queryClient = useQueryClient();
  const read = useQuery({ queryKey: BLOCKED_KEY, queryFn: () => api.blocked() });
  const unblock = useMutation({
    mutationFn: (b: BlockedPhone) => api.unblock(b.id ?? ''),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['lending', 'loan-requests'] }),
    meta: { success: (_: void, b: BlockedPhone) => `${showPhone(b.phone)} can send requests again`, what: 'Unblocking the number' },
  });
  if (read.error) return <Problem error={read.error} />;
  if (!read.data?.length) return null;
  return (
    <section className="rt-card stack" aria-labelledby="blocked-title">
      <h2 id="blocked-title">Blocked numbers</h2>
      <p className="hint">You get no requests from these numbers.</p>
      <Problem error={unblock.error} />
      <ul className="ln-list">
        {read.data.map((b) => (
          <li key={b.id} className="ln-item-head">
            <span className="num">{showPhone(b.phone)}</span>
            <BusyButton type="button" busy={unblock.isPending && unblock.variables?.id === b.id} aria-label={`Unblock ${showPhone(b.phone)}`} onClick={() => unblock.mutate(b)}>Unblock</BusyButton>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RequestList() {
  const api = useLoanRequestsApi();
  const today = useBusinessToday();
  const [show, setShow] = useState<LoanRequestStatus>('new');
  const summary = useRequestSummary(true);
  const pages = useInfiniteQuery({
    queryKey: ['lending', 'loan-requests', 'list', show],
    queryFn: ({ pageParam, signal }) => api.list(show, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
  });
  const items = joined(pages.data?.pages);
  const list = REQUEST_LISTS.find((l) => l.value === show) as (typeof REQUEST_LISTS)[number];
  const nothing = pages.data !== undefined && items.length === 0;
  const off = summary.data?.open === false;
  return (
    <>
      <Problem error={summary.error} />
      {summary.data && <AskLink summary={summary.data} alone={show === 'new' && nothing} />}
      <Segmented label="Requests to show" equal options={REQUEST_LISTS.map((l) => ({ value: l.value, label: l.value === 'new' && summary.data?.waiting ? `${l.label} (${summary.data.waiting})` : l.label }))} value={show} onChange={setShow} />
      <ListLoading read={pages} what="requests" />
      <Problem error={pages.error} />
      {pages.error && <button type="button" className="btn-block" onClick={() => void pages.refetch()}>Try again</button>}
      {nothing && <p className="empty-state">{list.empty}{show === 'new' && !off && ' Share your link and what customers send comes here.'}</p>}
      {items.length > 0 && <RequestRows items={items} today={today} />}
      {pages.hasNextPage && (
        <button type="button" className="btn-block" disabled={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>
          {pages.isFetchingNextPage ? 'Loading' : 'Load more'}
        </button>
      )}
      {show === 'refused' && <BlockedNumbers />}
    </>
  );
}

export function LoanRequests() {
  const { me } = useStaff();
  return <LendingGate title="Loan requests">{mayApply(me) ? <RequestList /> : <NoAccess what="loan requests" />}</LendingGate>;
}

export const Route = createLazyRoute('/staff/lending/requests')({ component: LoanRequests });
