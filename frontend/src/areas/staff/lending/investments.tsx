import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { PageTitle } from '../../../app/ui/PageFrame';
import { ExportButton } from '../../../app/ui/ExportButton';
import { Highlight, NoResults, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { investments, type Investment } from '../../../api/investments';
import { branchFilter } from '../../../auth/branch';
import { useStaff } from '../context';
import { MemberLink } from './member-ui';
import { Problem } from '../retail/ui';
import { INVESTMENTS_OPEN, PRODUCTS_MANAGE, may, showInvestments } from './investment-state';
import { money, words } from './loan-state';
import { showDate } from '../../../app/ui/DateField';
import { Amount, LenderList, ListLoading, RowBody, Rows, joined, sameBranch } from './lender-list';
import { showSavings } from './savings-permissions';
import { Amounts } from '../../../components/Amounts';
import { RefusedPage, lendingOff } from '../switched-off';

// Investments (FR-INV-02, FR-INV-12): find an investment by its account number, the member's
// number, name or phone, filter by status, and open it; the member tab lists one member's investments.
// The list follows the branch chosen at the top of the page and pages with the server's cursor.

export const STATUSES = ['', 'active', 'matured', 'pending_funding', 'paid_out', 'rolled_over', 'withdrawn_early', 'cancelled'];

/** The investments sub-menu: over a page, and under the list on a phone. */
function InvestmentsNav() {
  const { me } = useStaff();
  return (
    <nav className="iv-nav" aria-label="Investments" data-tour="investments-nav">
      <Link to="/staff/lending/investments" activeOptions={{ exact: true }}>All</Link>
      <Link to="/staff/lending/investments/maturities">Maturities</Link>
      {may(me, INVESTMENTS_OPEN) && <Link to="/staff/lending/investments/new">New investment</Link>}
      <Link to="/staff/lending/investments/products">{may(me, PRODUCTS_MANAGE) ? 'Products setup' : 'Products'}</Link>
    </nav>
  );
}

/** Shows its children only to a session that may read investments, with the investments sub-menu. */
export function InvestmentsGate({ title, children, form = false }: { title: string; children: ReactNode; /** A page to fill in, as LendingGate's. */ form?: boolean }) {
  const { me } = useStaff();
  if (!showInvestments(me)) return <RefusedPage title={title} off={lendingOff(me, showInvestments)} className="rt ln" />;
  return (
    <main className={form ? 'rt ln page-form' : 'rt ln'}>
      <PageTitle title={title} />
      <InvestmentsNav />
      {children}
    </main>
  );
}

const HEADS = ['State', 'Amount', 'Ends on'];

export function InvestmentRows({ items, term = '', headed }: { items: Investment[]; term?: string; headed?: boolean }) {
  if (items.length === 0) return <p className="empty-state">No investments match. Change the search or filters, or add one with New investment.</p>;
  return (
    <Rows heads={HEADS} label="Investments" headed={headed}>
      {items.map((i) => (
        <li key={i.id}>
          <Link className="ps-line ln-item" to="/staff/lending/investments/$investmentId" params={{ investmentId: i.id ?? '' }}>
            <RowBody
              heads={HEADS}
              row={{
                name: <Highlight text={i.member_name || `Member ${i.member_no ?? ''}`} term={term} />,
                no: <Highlight text={i.account_no ?? ''} term={term} />,
                figures: [i.status === 'active' ? 'Running' : words(i.status), <Amount key="a" minor={i.principal_minor} currency={i.currency} />, i.maturity_date ? showDate(i.maturity_date) : 'Not started'],
                note: (i.return_available_minor ?? 0) > 0 ? <span className="rt-flag">Return due <Amounts>{money(i.return_available_minor, i.currency)}</Amounts></span> : undefined,
              }}
            />
          </Link>
        </li>
      ))}
    </Rows>
  );
}

function useInvestmentPages(q: string, status: string, memberId?: string) {
  const { branch } = useStaff();
  const pages = useInfiniteQuery({
    queryKey: ['lending', 'investments', branch, q, status, memberId ?? ''],
    queryFn: ({ pageParam, signal }) => investments.list({ q, status, memberId, branchIds: branchFilter(branch), cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: branch !== null,
    placeholderData: sameBranch(branch, 2),
  });
  return {
    pages,
    items: joined(pages.data?.pages),
    waiting: pages.isPending && branch !== null,
    fetching: pages.isPlaceholderData || (pages.isFetching && !pages.isFetchingNextPage),
  };
}

function MoreButton({ pages }: { pages: ReturnType<typeof useInvestmentPages>['pages'] }) {
  if (!pages.hasNextPage) return null;
  return (
    <button type="button" className="btn-block" disabled={pages.isFetchingNextPage || pages.isPlaceholderData} onClick={() => void pages.fetchNextPage()}>
      {pages.isFetchingNextPage ? 'Loading' : 'Load more'}
    </button>
  );
}

export function Investments() {
  const { branch, me } = useStaff();
  const search = useLiveSearch();
  const [status, setStatus] = useState('');
  const { pages, items, waiting, fetching } = useInvestmentPages(search.term, status);
  if (!showInvestments(me)) return <InvestmentsGate title="Investments">{null}</InvestmentsGate>;
  const chip = (value: string) => ({ key: value, label: words(value), on: status === value, onTap: () => setStatus(status === value ? '' : value) });
  return (
    <LenderList
      id="inv-q" title="Investments" label="Account number, member number, name or phone" placeholder="Search investments" tour="investments-search" filterTour="investments-status"
      search={search} fetching={fetching} shown={pages.data ? items.length : undefined} more={pages.hasNextPage}
      chips={[...(status !== '' && !['active', 'matured'].includes(status) ? [chip(status)] : []), chip('active'), chip('matured')]}
      onClear={() => setStatus('')} heads={HEADS}
      filters={(
        <>
          <label htmlFor="inv-status">Status</label>
          <select id="inv-status" data-tour="investments-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            {STATUSES.map((s) => <option key={s} value={s}>{s === '' ? 'All' : words(s)}</option>)}
          </select>
        </>
      )}
      nav={<InvestmentsNav />}
      // Issue #1317 (ADR-196): every investment under the shop, status and search on screen; the search is kept masked.
      exporter={<ExportButton exportKey="lending.export.investments" what="the investments on screen, every one, not only the ones loaded" params={{ branch_id: branchFilter(branch), status: status || undefined, q: search.term || undefined }} />}
    >
      {waiting && <ListLoading read={pages} what="investments" />}
      <Problem error={pages.error} />
      {pages.data && (
        <SearchResults fetching={fetching}>
          {items.length === 0 && search.term ? <NoResults term={search.term} onClear={search.clear} noun="investments" /> : <InvestmentRows items={items} term={search.term} />}
        </SearchResults>
      )}
      <MoreButton pages={pages} />
    </LenderList>
  );
}

const memberRoute = getRouteApi('/staff/lending/investments/member/$memberId');

/** The member investments tab: every investment of one member, and a new one for them. */
export function MemberInvestmentsBody({ memberId }: { memberId: string }) {
  const { me } = useStaff();
  const { pages, items, waiting } = useInvestmentPages('', '', memberId);
  const first = items[0];
  const held = items
    .filter((i) => ['active', 'matured'].includes(i.status ?? ''))
    .reduce((sum, i) => sum + (i.principal_held_minor ?? 0), 0);
  return (
    <>
      {first && (
        <p className="ln-muted">
          Member <MemberLink memberId={memberId}>{first.member_no}</MemberLink>. Held now: <strong><Amounts>{money(held, first.currency)}</Amounts></strong> in {items.filter((i) => ['active', 'matured'].includes(i.status ?? '')).length} open investments.
          {showSavings(me) && (
            <>
              {' '}
              <Link to="/staff/lending/members/$memberId/savings" params={{ memberId }}>Savings of this member</Link>
            </>
          )}
        </p>
      )}
      {may(me, INVESTMENTS_OPEN) && (
        <Link className="btn rt-primary" to="/staff/lending/investments/member/$memberId/new" params={{ memberId }} data-tour="member-investments-new">
          New investment for this member
        </Link>
      )}
      <div data-tour="member-investments-list">
        {waiting && <p className="loading">Loading investments</p>}
        <Problem error={pages.error} />
        {pages.data && (items.length === 0 ? <p className="empty-state">This person has no investments.</p> : <InvestmentRows items={items} headed />)}
      </div>
      <MoreButton pages={pages} />
    </>
  );
}

function MemberInvestments() {
  const { memberId } = memberRoute.useParams();
  const { items } = useInvestmentPages('', '', memberId);
  const first = items[0];
  return (
    <InvestmentsGate title={first ? `Investments of ${first.member_name ?? ''}` : 'Member investments'}>
      <MemberInvestmentsBody memberId={memberId} />
    </InvestmentsGate>
  );
}

export const Route = createLazyRoute('/staff/lending/investments')({ component: Investments });
export const MemberRoute = createLazyRoute('/staff/lending/investments/member/$memberId')({ component: MemberInvestments });
