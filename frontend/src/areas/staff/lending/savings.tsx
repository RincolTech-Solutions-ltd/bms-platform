import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { PlacedTitle, ReportToolsPlace } from '../../../app/ui/PeriodPicker';
import { ExportButton } from '../../../app/ui/ExportButton';
import { Highlight, NoResults, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { savings, type SavingsAccount } from '../../../api/savings';
import { branchFilter } from '../../../auth/branch';
import { useStaff } from '../context';
import { Problem } from '../retail/ui';
import type { Me } from '../../../api/client';
import { words } from './loan-state';
import { Amount, LenderList, ListLoading, RowBody, Rows, joined, sameBranch } from './lender-list';
import { mayManageProducts, showSavings } from './savings-permissions';
import { RefusedPage, lendingOff } from '../switched-off';

// Savings accounts (FR-SAV-02): find an account by its number, the member's number, name or phone, filter
// by status, and open it. The list follows the branch chosen at the top of the page and pages with
// the server's cursor ("Load more"). Product set-up is one tap away for those who manage it.

export const SAVINGS_STATUSES = ['', 'active', 'dormant', 'frozen', 'closed'];

/** The badge class for an account status: the state is in the words too, colour only helps. */
export function savingsBadge(status: string | undefined): string {
  switch (status) {
    case 'active':
      return 'badge badge-success';
    case 'dormant':
      return 'badge badge-warning';
    case 'frozen':
      return 'badge badge-danger';
    default:
      return 'badge';
  }
}

/** Accounts and Products, as two 48px links. */
function SavingsNav({ me }: { me: Me }) {
  return (
    <nav className="sv-nav" aria-label="Savings" data-tour="savings-nav">
      <Link to="/staff/lending/savings" activeOptions={{ exact: true }}>Accounts</Link>
      {mayManageProducts(me) && <Link to="/staff/lending/savings/products">Products</Link>}
    </nav>
  );
}

/** Shows its children only to a session that may read savings, with the savings sub-navigation. */
export function SavingsGate({ title, children }: { title: string; children: ReactNode }) {
  const { me } = useStaff();
  if (!showSavings(me)) return <RefusedPage title={title} off={lendingOff(me, showSavings)} className="rt ln" />;
  return (
    <main className="rt ln">
      {/* The statement puts its days beside the title (issue #1507). */}
      <ReportToolsPlace>
        <PlacedTitle title={title} />
        <SavingsNav me={me} />
        {children}
      </ReportToolsPlace>
    </main>
  );
}

const HEADS = ['Account', 'Balance'];

export function AccountRows({ items, term = '', headed }: { items: SavingsAccount[]; term?: string; headed?: boolean }) {
  if (items.length === 0) return <p className="empty-state">No savings accounts match. Change the search or filters, or open one from the member's page.</p>;
  return (
    <Rows heads={HEADS} label="Savings accounts" headed={headed}>
      {items.map((a) => (
        <li key={a.id}>
          <Link className="ps-line ln-item" to="/staff/lending/savings/accounts/$accountId" params={{ accountId: a.id ?? '' }}>
            <RowBody
              heads={HEADS}
              row={{
                name: <Highlight text={a.member_name || `Member ${a.member_no ?? ''}`} term={term} />,
                no: <Highlight text={a.account_no ?? ''} term={term} />,
                figures: [<>{a.product_name}{a.status !== 'active' && `, ${words(a.status).toLowerCase()}`}</>, <Amount key="b" minor={a.balance_minor ?? 0} currency={a.currency} />],
              }}
            />
          </Link>
        </li>
      ))}
    </Rows>
  );
}

export function Accounts() {
  const { branch, me } = useStaff();
  const search = useLiveSearch();
  const [status, setStatus] = useState('');
  const pages = useInfiniteQuery({
    queryKey: ['savings', 'accounts', branch, search.term, status],
    queryFn: ({ pageParam, signal }) => savings.listAccounts({ q: search.term, status, branchIds: branchFilter(branch), cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: branch !== null,
    placeholderData: sameBranch(branch, 2),
  });
  const items = joined(pages.data?.pages);
  const fetching = pages.isPlaceholderData || (pages.isFetching && !pages.isFetchingNextPage);
  if (!showSavings(me)) return <SavingsGate title="Savings">{null}</SavingsGate>;
  return (
    <LenderList
      id="sv-q" title="Savings" label="Account number, member number, name or phone" placeholder="Search savings" tour="savings-search" filterTour="savings-status"
      search={search} fetching={fetching} shown={pages.data ? items.length : undefined} more={pages.hasNextPage}
      chips={SAVINGS_STATUSES.filter((s) => s !== '').map((s) => ({ key: s, label: words(s), on: status === s, onTap: () => setStatus(status === s ? '' : s) }))}
      onClear={() => setStatus('')} heads={HEADS}
      filters={(
        <>
          <label htmlFor="sv-status">Status</label>
          <select id="sv-status" data-tour="savings-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            {SAVINGS_STATUSES.map((s) => <option key={s} value={s}>{s === '' ? 'All' : words(s)}</option>)}
          </select>
        </>
      )}
      nav={<SavingsNav me={me} />}
      // Issue #1317 (ADR-196): every account under the shop, status and search on screen; the search is kept masked.
      exporter={<ExportButton exportKey="lending.export.savings" what="the savings accounts on screen, every one, not only the ones loaded" params={{ branch_id: branchFilter(branch), status: status || undefined, q: search.term || undefined }} />}
    >
      {branch !== null && <ListLoading read={pages} what="savings accounts" />}
      <Problem error={pages.error} />
      {pages.data && (
        <SearchResults fetching={fetching}>
          {items.length === 0 && search.term ? <NoResults term={search.term} onClear={search.clear} noun="savings accounts" /> : <AccountRows items={items} term={search.term} />}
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

export const Route = createLazyRoute('/staff/lending/savings')({ component: Accounts });
