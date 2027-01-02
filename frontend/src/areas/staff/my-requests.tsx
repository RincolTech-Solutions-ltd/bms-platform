import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { showWhen } from '../../api/business-day';
import { type Approval, api, listMyApprovals, problemOf } from '../../api/client';
import { formatMinor } from '../../components/money';
import { EmptyState, SkeletonList } from '../../components/states';
import { BusyButton } from '../../app/ui/BusyButton';
import { PageTitle } from '../../app/ui/PageFrame';
import { useHashSection } from '../../app/ui/useHashSection';
import { NeedsInternet, OnlineOnly } from '../../offline/keep-entry';
import { ACTION_WORDS, Closed, useClosedRequests } from './approvals';
import { requestAnchor } from './retail/ui';

// My requests (issue #1850): what the person sent for approval and still waits, with Cancel, then what was closed and why. Their own only,
// as the server gives it, so it needs no right to read approvals. Whoever has that right finds their own on Approvals too.

/** One of the person's own requests that waits. Cancelled at the moment it was answered, it says what came first and offers nothing more. */
function Waiting({ item, id }: { item: Approval; id: string }) {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const cancel = useMutation({
    mutationFn: async () => {
      const { error } = await api.POST('/api/v1/approvals/{approval_id}/cancel', { params: { path: { approval_id: id } } });
      if (error) throw error;
    },
    // All is read again, not only the approvals: a sale opened before would still say it waits (issue #1877).
    onSuccess: () => void queryClient.invalidateQueries(),
    onError: (error) => {
      const said = problemOf(error).detail;
      if (said) setMessage(said);
      // What it is now is read back: an answer can be lost on the way after the server saved it.
      void listMyApprovals().then((now) => {
        const waits = (now.items ?? []).some((i) => i.id === id);
        setOver(!waits);
        if (!waits) void queryClient.invalidateQueries();
        if (!said) setMessage(waits ? 'No answer came back and this request still waits, so it is not known yet whether it was cancelled. Wait a moment, then try again.' : 'This request no longer waits.');
      }, () => { if (!said) setMessage('No answer came back, so it is not known whether this was cancelled. Open My requests again to see it.'); });
    },
    meta: { success: () => 'Request cancelled', what: 'Cancelling the request' },
  });
  return (
    <li id={requestAnchor(id)} className="request-row">
      <p className="request-what">
        <span>{ACTION_WORDS[item.action_type ?? ''] ?? 'A request'}</span>
        {item.amount_minor != null && item.currency && <>{' '}<span className="list-row-amount">{formatMinor(item.amount_minor, item.currency)}</span></>}
      </p>
      <p className="hint">Sent {showWhen(item.requested_at)}.{!over && ' It is carried out once it is approved.'}</p>
      {message && <p role="alert" className="alert alert-info">{message}</p>}
      {item.can_cancel && !over && (
        <OnlineOnly what="Cancelling a request" quiet>
          <BusyButton busy={cancel.isPending} disabled={cancel.isPending} onClick={() => cancel.mutate()}>Cancel my request</BusyButton>
        </OnlineOnly>
      )}
    </li>
  );
}

export function MyRequests() {
  const mine = useQuery({ queryKey: ['approvals', 'mine'], queryFn: listMyApprovals });
  const closed = useClosedRequests();
  const items = mine.data?.items ?? [];
  useHashSection(mine.data !== undefined, 'section');
  return (
    <main>
      <PageTitle title="My requests" />
      <NeedsInternet what="Cancelling a request" />
      <div data-tour="my-requests-list">
        {mine.isPending && <SkeletonList label="Loading your requests" />}
        {mine.isError && <p role="alert" className="alert alert-danger">Could not load your requests.</p>}
        {mine.data && items.length === 0 && !closed.isPending && (closed.data?.items ?? []).length === 0 && (
          <EmptyState title="Nothing waiting.">What you send for approval is here until it is approved or refused.</EmptyState>
        )}
        {items.length > 0 && (
          <section className="ui-card" aria-label="Waiting for approval">
            <header className="ui-card-head"><h2 className="ui-card-title">Waiting for approval</h2></header>
            <ul className="row-list">
              {items.map((item) => item.id && <Waiting key={item.id} item={item} id={item.id} />)}
            </ul>
          </section>
        )}
      </div>
      <Closed />
    </main>
  );
}

export const Route = createLazyRoute('/staff/my-requests')({ component: MyRequests });
