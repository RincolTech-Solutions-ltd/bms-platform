import { useInfiniteQuery, useQueries } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { Highlight, NoResults, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { useMembersApi } from '../../../api/lending-context';
import type { MemberListItem } from '../../../api/members';
import { branchFilter } from '../../../auth/branch';
import { EmptyState } from '../../../components/states';
import { useStaff } from '../context';
import { Problem } from '../retail/ui';
import { words } from './loan-state';
import { holds, mayCreateMember, showMembers } from './member-permissions';
import { Amount, LenderList, ListLoading, RowBody, Rows, joined, sameBranch } from './lender-list';
import { LOANS_READ } from './permissions';
import { lending, type MemberLoanPosition } from '../../../api/lending';
import { kycWords } from './member-state';
import { CustomerNav, MembersGate } from './member-ui';
import { ExportButton } from '../../../app/ui/ExportButton';

// Members (FR-MEM-11): find a member as you type by number, name, phone or national ID (the words never go in the address),
// filter by status, open one, or add a new one. The list follows the branch chosen at the top and pages with the server's
// cursor ("Load more"). A row says whether the details are complete, what the member owes and how late it is (issue #1404), the last
// two only for a person who may read the loans of the member's branch. The phone and the ID are on the member's own page.

const STATUS = [
  { value: '', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Not active' },
  { value: 'exited', label: 'Left' },
];

const HEADS = ['Details', 'Owes', 'Late'];

/** What each member owes on running loans, by member; `by` is undefined while it is not known, and `missing` says it could not be read. */
export function useOwed(items: MemberListItem[], may: boolean): { by?: ReadonlyMap<string, MemberLoanPosition[]>; missing: boolean; again: () => void } {
  const ids = items.map((m) => m.id ?? '').filter((id) => id !== '');
  // Asked a page at a time, so a longer list asks only for the members it added.
  const pages = useQueries({
    queries: Array.from({ length: may ? Math.ceil(ids.length / PAGE) : 0 }, (_, i) => ids.slice(i * PAGE, (i + 1) * PAGE)).map((page) => ({
      queryKey: ['lending', 'loans', 'positions', page], queryFn: () => lending.memberPositions(page),
    })),
  });
  const missing = pages.some((p) => p.data === undefined && (p.isError || p.fetchStatus === 'paused'));
  const again = () => pages.forEach((p) => { if (p.data === undefined) void p.refetch(); });
  if (!may || pages.some((p) => p.data === undefined)) return { missing, again };
  const by = new Map<string, MemberLoanPosition[]>(ids.map((id) => [id, []]));
  for (const p of pages.flatMap((q) => q.data ?? [])) by.get(p.member_id ?? '')?.push(p);
  return { by, missing, again };
}
const PAGE = 25;

export function MemberRows({ items, term = '' }: { items: MemberListItem[]; term?: string }) {
  const { me } = useStaff();
  const may = holds(me, LOANS_READ);
  const { by: owed, missing, again } = useOwed(items, may);
  const heads = may ? HEADS : HEADS.slice(0, 1);
  return (
    <>
    {missing && (
      <div className="alert alert-warning" role="status">
        <p>What members owe could not be read, so Owes and Late are empty.</p>
        <button type="button" onClick={again}>Try again</button>
      </div>
    )}
    <Rows heads={heads} label="Members" tour="members-list">
      {items.map((m) => {
        const loans = owed?.get(m.id ?? '');
        const late = Math.max(0, ...(loans ?? []).map((l) => l.days_past_due ?? 0));
        const status = [m.status && m.status !== 'active' ? words(m.status) : '', m.is_blacklisted ? 'Blacklisted' : ''].filter(Boolean).join(', ');
        // A member of a branch whose loans this person may not read says nothing of loans, never that they owe nothing.
        const known = holds(me, LOANS_READ, m.branch_id);
        return (
          <li key={m.id}>
            <Link className="ps-line ln-item" to="/staff/lending/members/$memberId" params={{ memberId: m.id ?? '' }}>
              <RowBody
                heads={heads}
                row={{
                  name: <Highlight text={m.full_name ?? ''} term={term} />,
                  no: <Highlight text={m.member_no ?? ''} term={term} />,
                  figures: [
                    kycWords(m.kyc_status),
                    ...(may ? [
                      !known || loans === undefined ? '' : loans.length === 0 ? 'Nothing' : loans.map((l) => <Amount key={l.currency} minor={l.owed_minor} currency={l.currency} />),
                      !known || loans === undefined ? '' : late > 0 ? <span className="rt-flag">{late === 1 ? '1 day' : `${late} days`}</span> : 'No',
                    ] : []),
                  ],
                  note: status || undefined,
                }}
              />
            </Link>
          </li>
        );
      })}
    </Rows>
    </>
  );
}

export function Members() {
  const { me, branch } = useStaff();
  const api = useMembersApi();
  const search = useLiveSearch();
  const [status, setStatus] = useState('');
  const pages = useInfiniteQuery({
    queryKey: ['members', 'list', branch, search.term, status],
    queryFn: ({ pageParam, signal }) => api.list({ q: search.term, status, branchIds: branchFilter(branch), cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: branch !== null,
    placeholderData: sameBranch(branch, 2),
  });
  const items = joined(pages.data?.pages);
  const fetching = pages.isPlaceholderData || (pages.isFetching && !pages.isFetchingNextPage);
  const add = mayCreateMember(me);
  if (!showMembers(me)) return <MembersGate title="Members">{null}</MembersGate>;

  return (
    <LenderList
      id="member-q" title="Members" label="Member number, name, phone or national ID" placeholder="Search members" tour="member-search" filterTour="member-status"
      search={search} fetching={fetching} shown={pages.data ? items.length : undefined} more={pages.hasNextPage}
      chips={STATUS.filter((s) => s.value !== '').map((s) => ({ key: s.value, label: s.label, on: status === s.value, onTap: () => setStatus(status === s.value ? '' : s.value) }))}
      onClear={() => setStatus('')} heads={holds(me, LOANS_READ) ? HEADS : HEADS.slice(0, 1)}
      filters={(
        <>
          <label htmlFor="member-status">Status</label>
          <select id="member-status" data-tour="member-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            {STATUS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </>
      )}
      nav={<CustomerNav />}
      add={add ? { to: '/staff/lending/members/new', label: 'Add a member', tour: 'member-add' } : undefined}
      exporter={<ExportButton exportKey="lending.export.members" what="the members on screen, every one, not only the ones loaded" params={{ branch_id: branchFilter(branch), status, q: search.term }} />}
    >
      {branch !== null && <ListLoading read={pages} what="members" />}
      <Problem error={pages.error} />
      {pages.data && (
        <SearchResults fetching={fetching}>
          {items.length === 0 && search.term ? (
            <NoResults term={search.term} onClear={search.clear} noun="members" />
          ) : items.length === 0 ? (
            <EmptyState title="No members yet." action={add ? <Link to="/staff/lending/members/new" className="btn">Add the first member</Link> : undefined}>
              Members of this branch appear here once they are added.
            </EmptyState>
          ) : (
            <MemberRows items={items} term={search.term} />
          )}
        </SearchResults>
      )}
      {pages.hasNextPage && (
        <button type="button" className="btn-block" disabled={pages.isFetchingNextPage || pages.isPlaceholderData} onClick={() => void pages.fetchNextPage()}>
          {pages.isFetchingNextPage ? 'Loading' : 'Load more'}
        </button>
      )}
    </LenderList>
  );
}

export const Route = createLazyRoute('/staff/lending/members')({ component: Members });
