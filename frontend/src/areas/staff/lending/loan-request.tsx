import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { useLoanRequestsApi } from '../../../api/lending-context';
import type { LoanRequest } from '../../../api/loan-requests';
import { showWhen } from '../../../api/business-day';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { NoAccess } from '../../../app/ui/EmptyState';
import { SettingRow } from '../../../app/ui/SettingRow';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { Amounts } from '../../../components/Amounts';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { useStaff } from '../context';
import { Problem } from '../retail/ui';
import { purposeWords, termWords } from './application-state';
import { nextStep, requestPurpose, sentWords, whenWords } from './loan-request-state';
import { CallButton } from './loan-top';
import { LendingGate } from './loans';
import { money } from './loan-state';
import { mayCreateMember } from './member-permissions';
import { mayApply } from './permissions';

// One loan request (issue #1823, ADR-256, FR-ORG-12, FR-ORG-13): what the customer typed, whether the number is a member's, and one main
// way on: the normal application with it filled in, or the normal member form first. Or it is refused, and the number blocked. Nothing
// is written about a member or a loan until that form is saved.

export const requestKey = (id: string | undefined) => ['lending', 'loan-requests', 'one', id] as const;

/** The request a form was opened from; null when it was opened on its own. */
export function useGivenRequest(id: string | undefined) {
  const api = useLoanRequestsApi();
  return useQuery({ queryKey: requestKey(id), queryFn: () => api.get(id ?? ''), enabled: !!id });
}

function Asked({ r, today }: { r: LoanRequest; today: string }) {
  return (
    <section className="rt-card ln-asked" aria-label="What they asked for" data-tour="loan-request-asked">
      <p className="ln-asked-amount"><strong className="num"><Amounts>{money(r.amount_minor, r.currency)}</Amounts></strong> over {termWords(r.term_count, r.term_unit)}</p>
      <p>{purposeWords(r.purpose_category)}{r.purpose_text ? `: ${r.purpose_text}` : ''}</p>
      <p className="ln-muted">{sentWords(r, today)}</p>
      <CallButton phone={r.phone} name={r.full_name ?? 'the customer'} />
    </section>
  );
}

/** What it said before: whoever knows a number can send again for it, so staff see that the details are not the first ones. */
function Changed({ r, today }: { r: LoanRequest; today: string }) {
  if (!r.earlier?.length) return null;
  return (
    <section className="rt-card stack" aria-labelledby="changed-title">
      <h2 id="changed-title">Changed since it was first sent</h2>
      <p>The details above are the last ones sent. Ask the customer which are right.</p>
      <ul className="ln-list">
        {r.earlier.map((v) => (
          <li key={v.sent_at} className="ln-asked">
            <p className="ln-muted">Sent {whenWords(v.sent_at ?? '', today)}</p>
            <p>{v.full_name}</p>
            <p><strong className="num"><Amounts>{money(v.amount_minor, v.currency)}</Amounts></strong> over {termWords(v.term_count, v.term_unit)}</p>
            <p>{requestPurpose(v)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Answered({ r }: { r: LoanRequest }) {
  const by = `${r.decided_by_name ? ` by ${r.decided_by_name}` : ''}${r.decided_at ? ` on ${showWhen(r.decided_at)}` : ''}`;
  return (
    <section className="rt-card stack" aria-label="The answer">
      <p>{r.status === 'taken' ? `Taken as a loan application${by}.` : `Refused${by}.`}{r.status === 'refused' && r.blocked && ' The number is blocked.'}</p>
      {r.loan_id && <Link className="btn btn-block" to="/staff/lending/loans/$loanId" params={{ loanId: r.loan_id }}>Open loan {r.loan_no}</Link>}
    </section>
  );
}

function Refuse({ r, onClose }: { r: LoanRequest; onClose: () => void }) {
  const api = useLoanRequestsApi();
  const queryClient = useQueryClient();
  const [block, setBlock] = useState(false);
  const refuse = useMutation({
    mutationFn: () => api.refuse(r.id ?? '', block),
    onSuccess: (now) => {
      queryClient.setQueryData(requestKey(r.id), now);
      void queryClient.invalidateQueries({ queryKey: ['lending', 'loan-requests'] });
      onClose();
    },
    meta: { success: 'Request refused', what: 'Refusing the request' },
  });
  return (
    <section className="rt-card stack" aria-labelledby="refuse-title">
      <h2 id="refuse-title">Refuse this request?</h2>
      <p>The app does not tell the customer. Call them if you want to explain.</p>
      {!r.blocked && <SettingRow title="Block this number too" hint="You get no more requests from it." checked={block} onChange={(e) => setBlock(e.target.checked)} />}
      <Problem error={refuse.error} />
      <div className="ln-two">
        <button type="button" onClick={onClose}>Keep it</button>
        <BusyButton type="button" className="btn-danger" busy={refuse.isPending} onClick={() => refuse.mutate()}>Refuse</BusyButton>
      </div>
    </section>
  );
}

const applyWith = (r: LoanRequest, memberId?: string) => ({ to: '/staff/lending/applications/new' as const, search: { memberId, requestId: r.id } });

/** Whose number it is, in words, and the way on. */
function Waiting({ r }: { r: LoanRequest }) {
  const { me } = useStaff();
  const [refusing, setRefusing] = useState(false);
  const next = nextStep(r);
  const mayAdd = mayCreateMember(me);
  const refuse = <button type="button" onClick={() => setRefusing(true)}>Refuse</button>;
  const member = 'id' in next && <Link to="/staff/lending/members/$memberId" params={{ memberId: next.id }}>{next.name} ({next.no})</Link>;
  return (
    <>
      <section className="rt-card stack" aria-label="Whose number it is" data-tour="loan-request-member">
        {next.kind === 'member' && <p>This number belongs to your member {member}.</p>}
        {next.kind === 'inactive' && <p>This number belongs to {member}, who is not an active member. Make them active first to start an application.</p>}
        {next.kind === 'elsewhere' && <p>This number belongs to a member at another branch. Someone from that branch has to start the application.</p>}
        {next.kind === 'new' && <p>No member has this number.{mayAdd ? '' : ' Ask someone who adds members to add them first.'}</p>}
        {next.kind === 'several' && (
          <>
            <p>More than one member has this number. Choose who is asking.</p>
            {(r.members ?? []).filter((m) => m.status === 'active').map((m) => <Link key={m.member_id} className="btn btn-block" {...applyWith(r, m.member_id)}>{m.full_name} ({m.member_no})</Link>)}
          </>
        )}
        {next.kind === 'none-active' && (
          <>
            <p>More than one member has this number, and none of them is active. Make the right one active first to start an application.</p>
            {(r.members ?? []).map((m) => <Link key={m.member_id} className="btn btn-block" to="/staff/lending/members/$memberId" params={{ memberId: m.member_id ?? '' }}>Open {m.full_name} ({m.member_no})</Link>)}
          </>
        )}
        {next.kind === 'new' && <p><Link {...applyWith(r)}>They are a member with another number</Link></p>}
      </section>
      {refusing ? <Refuse r={r} onClose={() => setRefusing(false)} /> : (
        <ActionBar tour="loan-request-answer">
          {refuse}
          {next.kind === 'member' && <Link className="btn btn-primary" {...applyWith(r, next.id)}>Start the application</Link>}
          {next.kind === 'new' && mayAdd && <Link className="btn btn-primary" to="/staff/lending/members/new" search={{ requestId: r.id }}>Add as a member</Link>}
        </ActionBar>
      )}
    </>
  );
}

export function LoanRequestBody({ requestId }: { requestId: string }) {
  const { me } = useStaff();
  const today = useBusinessToday();
  const may = mayApply(me);
  const read = useGivenRequest(may ? requestId : undefined);
  const r = read.data;
  useCrumbLabel(r?.full_name);
  return (
    <LendingGate title={r?.full_name ?? 'Loan request'} form>
      {!may && <NoAccess what="loan requests" />}
      {may && read.isPending && <p className="loading">Loading the request</p>}
      <Problem error={read.error} />
      {read.error && <button type="button" className="btn-block" onClick={() => void read.refetch()}>Try again</button>}
      {r && <Asked r={r} today={today} />}
      {r && <Changed r={r} today={today} />}
      {r && (r.status === 'new' ? <Waiting r={r} /> : <Answered r={r} />)}
    </LendingGate>
  );
}

const route = getRouteApi('/staff/lending/requests/$requestId');

function LoanRequestPage() {
  return <LoanRequestBody requestId={route.useParams().requestId} />;
}

export const Route = createLazyRoute('/staff/lending/requests/$requestId')({ component: LoanRequestPage });
