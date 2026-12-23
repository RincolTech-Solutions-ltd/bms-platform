import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import type { ListChip } from '../../../app/ui/ListHeader';
import { NoResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import type { CollateralItem } from '../../../api/collateral';
import { useCollateralApi } from '../../../api/lending-context';
import { branchFilter } from '../../../auth/branch';
import { EmptyState } from '../../../components/states';
import { useOptionalStaff, useStaff } from '../context';
import { Problem } from '../retail/ui';
import { custodyWords, ownerWords, TYPES, typeWords } from './collateral-state';
import { mayManageCollateral, showCollateral } from './member-permissions';
import { Amount, LenderList, ListLoading, RowBody, Rows } from './lender-list';
import { CollateralGate, CustomerNav } from './member-ui';
import { Amounts } from '../../../components/Amounts';

// The collateral register (FR-COL-01 to FR-COL-06): every item in the branch chosen at the top, filtered by kind and by who
// holds it, each opening to its own page. The server has no free-text search over collateral, so the words typed here narrow
// the loaded items by description, reference and owner on this device (the member's own page lists a member's collateral).

const CUSTODY_FILTER = [
  { value: '', label: 'All' },
  { value: 'pledged', label: 'The owner keeps it' },
  { value: 'in_custody', label: 'We hold it' },
  { value: 'seized', label: 'Taken over' },
  { value: 'released', label: 'Given back' },
  { value: 'disposed', label: 'Sold or disposed of' },
];

const HEADS = ['Who keeps it', 'Worth about'];

export function CollateralRows({ items }: { items: CollateralItem[] }) {
  const tenantCurrency = useOptionalStaff()?.me.tenant_currency;
  if (items.length === 0) return <p className="empty-state">No items match.</p>;
  return (
    <Rows heads={HEADS} label="Collateral" tour="collateral-list">
      {items.map((c) => (
        <li key={c.id}>
          <Link className="ps-line ln-item" to="/staff/lending/collateral/$collateralId" params={{ collateralId: c.id ?? '' }}>
            <RowBody
              heads={HEADS}
              row={{
                name: c.description,
                no: c.reference_no,
                figures: [custodyWords(c.custody_status), <Amount key="w" minor={c.collateral_value_minor ?? c.estimated_value_minor} currency={c.currency ?? tenantCurrency} />],
                note: `${typeWords(c.collateral_type)}. Owner: ${c.owner_name ?? ownerWords(c.owner_relationship)}`,
              }}
            />
          </Link>
        </li>
      ))}
    </Rows>
  );
}

export function CollateralList() {
  const { me, branch } = useStaff();
  const api = useCollateralApi();
  const [type, setType] = useState('');
  const [custody, setCustody] = useState('');
  const search = useLiveSearch();
  const pages = useInfiniteQuery({
    queryKey: ['collateral', 'list', branch, type, custody],
    queryFn: ({ pageParam, signal }) => api.list({ type, custody, branchIds: branchFilter(branch), cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: branch !== null,
  });
  const all = (pages.data?.pages ?? []).flatMap((p) => p.items ?? []);
  const items = useMemo(() => {
    const t = search.term.toLowerCase();
    return t === '' ? all : all.filter((c) => [c.description, c.reference_no, c.owner_name].some((v) => (v ?? '').toLowerCase().includes(t)));
  }, [all, search.term]);
  const add = mayManageCollateral(me);
  if (!showCollateral(me)) return <CollateralGate title="Collateral">{null}</CollateralGate>;
  const kind = TYPES.find((t) => t.value === type);
  const keeper = (value: string): ListChip => ({ key: value, label: CUSTODY_FILTER.find((c) => c.value === value)?.label ?? value, on: custody === value, onTap: () => setCustody(custody === value ? '' : value) });
  return (
    <LenderList
      id="col-q" title="Collateral" label="Find an item among those loaded (description, reference or owner)" placeholder="Search the items below" tour="collateral-filters"
      search={search} fetching={pages.isFetching} shown={pages.data ? items.length : undefined} more={pages.hasNextPage}
      chips={[
        ...(kind ? [{ key: 'kind', label: kind.label, on: true, onTap: () => setType('') }] : []),
        ...(custody !== '' && !['in_custody', 'pledged'].includes(custody) ? [keeper(custody)] : []),
        keeper('in_custody'), keeper('pledged'),
      ]}
      onClear={() => { setType(''); setCustody(''); }} heads={HEADS}
      filters={(
        <>
          <label htmlFor="col-type">Kind</label>
          <select id="col-type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All</option>
            {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
          <label htmlFor="col-custody">Who keeps it</label>
          <select id="col-custody" value={custody} onChange={(e) => setCustody(e.target.value)}>
            {CUSTODY_FILTER.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </>
      )}
      nav={<CustomerNav />}
      add={add ? { to: '/staff/lending/collateral/new', label: 'Register collateral', tour: 'collateral-add' } : undefined}
    >
      {branch !== null && <ListLoading read={pages} what="collateral" />}
      <Problem error={pages.error} />
      {pages.data && all.length === 0 ? (
        <EmptyState title="No collateral registered." action={add ? <Link to="/staff/lending/collateral/new" className="btn">Register the first item</Link> : undefined}>
          Land titles, logbooks and other security appear here once they are registered.
        </EmptyState>
      ) : (
        pages.data && (items.length === 0 && search.term ? <NoResults term={search.term} onClear={search.clear} noun="items" /> : <CollateralRows items={items} />)
      )}
      {pages.hasNextPage && (
        <button type="button" className="btn-block" disabled={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>
          {pages.isFetchingNextPage ? 'Loading' : 'Load more'}
        </button>
      )}
    </LenderList>
  );
}

export const Route = createLazyRoute('/staff/lending/collateral')({ component: CollateralList });
