import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { PageTitle } from '../../../app/ui/PageFrame';
import { Highlight, NoResults, SearchResults } from '../../../app/ui/SearchBox';
import { showDate } from '../../../app/ui/DateField';
import type { ListChip } from '../../../app/ui/ListHeader';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { lending, type LoanListItem, type LoanTotals } from '../../../api/lending';
import { branchFilter } from '../../../auth/branch';
import { useStaff } from '../context';
import { Covers } from '../covers';
import { asOf, type FiguresCover } from '../covers-words';
import { Problem } from '../retail/ui';
import { loanStatusWords, money, words } from './loan-state';
import { useRequestSummary } from './loan-request-link';
import { canBringIn } from './existing-loans-state';
import { mayApply, showLending } from './permissions';
import { ExportButton } from '../../../app/ui/ExportButton';
import { Amount, LenderList, ListLoading, RowBody, Rows, joined, sameBranch, type LenderRow } from './lender-list';
import { Amounts } from '../../../components/Amounts';
import { Refused, lendingOff } from '../switched-off';

// Loans (FR-DIS, FR-REP): find a loan by its number, the member's number, name or phone, filter by
// status, and open it. The search runs as you type (useLiveSearch, #241). The list follows the branch
// chosen at the top of the page and pages with the server's cursor ("Load more"). It opens on the loans that are not finished
// (issue #1404): running loans first, the most days late first, then applications, in the server's own order over every page, with
// what is still owed on the running ones and the branch that sum covers. Ended loans are a filter; a search looks through every loan.

export const STATUSES = ['', 'approved', 'active', 'closed', 'written_off', 'submitted', 'appraised', 'draft', 'rejected', 'cancelled'];

// Brought in from a register and waiting for approval: an application like the rest, though nobody applied in the app.
const APPLICATIONS = ['approved', 'appraised', 'submitted', 'draft', 'brought_in'];
const ENDED = ['closed', 'written_off', 'rejected', 'cancelled', 'restructured'];

/** What the list shows: the loans not finished (how it opens), late loans, applications, ended loans, every loan, or one status. */
export const SHOWS: { value: string; label: string; statuses?: string[]; late?: boolean }[] = [
  { value: 'live', label: 'Running loans and applications', statuses: ['active', ...APPLICATIONS] },
  { value: 'late', label: 'Late loans', late: true },
  { value: 'applications', label: 'Applications', statuses: APPLICATIONS },
  { value: 'ended', label: 'Ended loans', statuses: ENDED },
  { value: 'all', label: 'All' },
  ...STATUSES.filter((s) => s !== '').map((s) => ({ value: s, label: words(s), statuses: [s] })),
];
const showOf = (value: string) => SHOWS.find((s) => s.value === value) ?? { value: 'live', label: '', statuses: ['active', ...APPLICATIONS] };

/** Shows its children only to a session that may read loans. */
export function LendingGate({ title, children, form = false }: { title: string; children: ReactNode; /** A page to fill in: the readable width of a form (issue #1505). */ form?: boolean }) {
  const { me } = useStaff();
  const open = showLending(me);
  return (
    <main className={form ? 'rt ln page-form' : 'rt ln'}>
      <PageTitle title={title} />
      {open ? children : <Refused off={lendingOff(me, showLending)} />}
    </main>
  );
}

/** The export's words for a filter: a group as `show`, one status as `status`, nothing for every loan. */
const exportOf = (value: string) => (value === 'all' ? {} : ['live', 'late', 'applications', 'ended'].includes(value) ? { show: value } : { status: value });

const HEADS = ['Still to pay', 'Due', 'Late'];

/** A loan as a row: a running one in figures, any other in words, since it has nothing to collect. */
function rowOf(l: LoanListItem, term: string): LenderRow {
  const late = l.days_late_now ?? l.days_past_due ?? 0;
  const name = <Highlight text={l.member_name || `Member ${l.member_no ?? ''}`} term={term} />;
  const no = <Highlight text={l.loan_no ?? ''} term={term} />;
  if (l.status === 'active') {
    return {
      name, no,
      figures: [
        <Amount key="owed" minor={l.total_outstanding_minor ?? 0} currency={l.currency} />,
        l.next_due_date ? showDate(l.next_due_date) : 'None',
        late > 0 ? <span className="rt-flag">{late === 1 ? '1 day' : `${late} days`}</span> : 'No',
      ],
    };
  }
  return { name, no, words: <><span>{loanStatusWords(l.status)}</span><span className="num"><Amounts>{money(l.approved_principal_minor ?? l.requested_principal_minor, l.currency)}</Amounts></span></> };
}

export function LoanRows({ items, term = '', headed }: { items: LoanListItem[]; term?: string; headed?: boolean }) {
  if (items.length === 0) return <p className="empty-state">No loans match. Change the search or filters, or start one with New loan application.</p>;
  return (
    <Rows heads={HEADS} label="Loans" headed={headed}>
      {items.map((l) => (
        <li key={l.id}>
          <Link className="ps-line ln-item" to="/staff/lending/loans/$loanId" params={{ loanId: l.id ?? '' }}><RowBody row={rowOf(l, term)} heads={HEADS} /></Link>
        </li>
      ))}
    </Rows>
  );
}

/** What is still owed on the running loans, one line per currency, under the branches and the day the answer says they are of. */
export function StillToCollect({ totals, covers, day }: { totals: LoanTotals[]; covers?: FiguresCover; day?: string }) {
  const loans = (n: number | undefined) => (n === 1 ? '1 loan' : `${n ?? 0} loans`);
  return (
    <div className="ll-total" data-testid="still-to-collect"><Covers of={covers} days={asOf(day)} />
      {totals.map((t) => (
        <p key={t.currency}>
          <strong className="num"><Amounts>{money(t.owed_minor, t.currency)}</Amounts></strong> still to pay on {loans(t.loans)}
          {(t.late_loans ?? 0) > 0 && <>. <span className="rt-flag"><Amounts>{money(t.late_minor, t.currency)}</Amounts> is late on {t.late_loans}</span></>}
        </p>
      ))}
    </div>
  );
}

export function Loans() {
  const { branch, me } = useStaff();
  const search = useLiveSearch();
  // Null until a filter is chosen. A search then looks through every loan, so an old one is found by its borrower's name, and the
  // Filter sheet says so; choosing Running loans and applications while a name is typed searches those alone.
  const [chosen, setShow] = useState<string | null>(null);
  const typed = search.term !== '';
  const show = chosen ?? (typed ? 'all' : 'live');
  const asked = showOf(show);
  const pages = useInfiniteQuery({
    queryKey: ['lending', 'loans', branch, search.term, asked.value],
    queryFn: ({ pageParam, signal }) => lending.listLoans({ q: search.term, statuses: asked.statuses, late: asked.late, collect: true, branchIds: branchFilter(branch), cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: branch !== null,
    placeholderData: sameBranch(branch, 2),
  });
  const items = joined(pages.data?.pages);
  const first = pages.data?.pages[0];
  // The total waits for the answer of the filter chosen (issue #1731): the last one's is another sum of money.
  const totals = pages.isPlaceholderData ? [] : (first?.totals ?? []);
  const fetching = pages.isPlaceholderData || (pages.isFetching && !pages.isFetchingNextPage);
  const waiting = useRequestSummary(mayApply(me)).data?.waiting ?? 0;
  if (!showLending(me)) return <LendingGate title="Loans">{null}</LendingGate>;

  const chip = (value: string, label: string): ListChip => ({ key: value, label, on: show === value, onTap: () => setShow(show === value ? null : value) });
  const used = ['late', 'applications', 'ended'];
  const chips = [
    ...(chosen !== null && !used.includes(show) && (show !== 'live' || typed) ? [chip(show, showOf(show).label)] : []),
    chip('late', 'Late'), chip('applications', 'Applications'), chip('ended', 'Ended'),
  ];
  return (
    <LenderList
      id="loan-q" title="Loans" label="Loan number, member number, name or phone" placeholder="Search loans" tour="loan-search" filterTour="loan-status"
      search={search} fetching={fetching} shown={pages.data ? items.length : undefined} more={pages.hasNextPage}
      chips={chips} onClear={() => setShow(null)} heads={HEADS}
      filters={(
        <>
          <label htmlFor="loan-status">Status</label>
          <select id="loan-status" data-tour="loan-status" value={show} onChange={(e) => setShow(e.target.value)}>
            {SHOWS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </>
      )}
      nav={(mayApply(me) || canBringIn(me)) ? (
        <>
          {mayApply(me) && <p><Link to="/staff/lending/requests">Loan requests from customers{waiting > 0 ? ` (${waiting} new)` : ''}</Link></p>}
          {canBringIn(me) && <p><Link to="/staff/lending/existing-loans">Bring in existing loans from a paper register</Link></p>}
        </>
      ) : undefined}
      add={mayApply(me) ? { to: '/staff/lending/applications/new', label: 'New loan application', tour: 'loan-apply' } : undefined}
      exporter={<ExportButton exportKey="lending.export.loans" what="the loans of this filter, every one, not only the ones loaded" params={{ branch_id: branchFilter(branch), ...exportOf(asked.value), q: search.term }} />}
      summary={search.term === '' && totals.length > 0 && <StillToCollect totals={totals} covers={first?.covers} day={first?.as_of} />}
    >
      {branch !== null && <ListLoading read={pages} what="loans" />}
      <Problem error={pages.error} />
      {pages.data && (
        <SearchResults fetching={fetching}>
          {items.length === 0 && search.term ? <NoResults term={search.term} onClear={search.clear} noun="loans" /> : <LoanRows items={items} term={search.term} />}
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

export const Route = createLazyRoute('/staff/lending/')({ component: Loans });
