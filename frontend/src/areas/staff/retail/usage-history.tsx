import { Loading } from '../../../components/states';
import { qtyWords } from './units-state';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { businessToday, lastDays, retail, type EntryDistance, type StockMovement, type UsageLevel, type UsageSummaryGroup } from '../../../api/retail';
import { ListChain, ListGroupBy, ViewSwitch, timeTitle, useListView, type TreeKind } from './list-chain';
import { ReportTool } from '../../../app/ui/PeriodPicker';
import { DaysOrSteps } from './shop-rail';
import { reportPage } from './report-page';
import { keepSteps, useFirstStep, useOpensOnSteps, useReportShops } from './reports-open';
import { USAGE_NAMES, USAGE_ORDER, USAGE_PLURALS, listUser, withoutShop, type ListSelection } from './list-chain-state';
import { PageDays } from '../../../app/ui/ReportHead';
import { DRILL_PARAM, useAddressText, useAddressValue, writeParams } from '../../../app/back';
import { SearchBox } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { Hint } from '../../../app/ui/Hint';
import { EmptyState } from '../../../app/ui/EmptyState';
import { useStaff } from '../context';
import { ENTRY_LOCATION, PROFIT, USAGE_REPORT, canUse, holds, holdsAt } from './permissions';
import { ReceiptPhoto } from './receipt-photo';
import { useEntryDistances, whereWords } from './entry-location';
import { UndoUsageAction, UndoneMark, undoneWords } from './usage-undo';
import { showDate, showQty } from './maths';
import { Gate, Money, Problem, useBranchName, useBranchView } from './ui';
import { useAddress, useBranchFromAddress } from './screen-link';
import { ToStock } from './analytics-ui';

// Past usage and damage (issue #145, AppSheet "Damaged or used stock not sold"): every item taken out of stock as used in the
// shop or damaged, newest first, in the days chosen, at the branch chosen at the top of the page (or every branch), and for
// one item if one is chosen. Read from the stock movements, so it needs only a stock read; the cost shows to the owner only.

/** "2.5 litre", the quantity taken out, without its minus sign. */
export function takenOut(m: StockMovement): string {
  const qty = showQty((m.qty ?? '0').replace(/^-/, ''));
  return qtyWords(qty, m.unit);
}

/** The business day of a movement, yyyy-mm-dd on the business's clock, the day the server's from and to filter by. */
export function dayOf(m: StockMovement): string {
  const at = new Date(m.at ?? '');
  return Number.isNaN(at.getTime()) ? '' : businessToday(at);
}

/** The cost of what was taken out, as the server sent it (retail.profit.read), never recomputed here; null otherwise. */
export function costOf(m: StockMovement): number | null {
  return m.line_cost_minor ?? null;
}

/**
 * Issue #818: the movements that are the first line of their entry in the list, worked out once per list, so Undo this entry
 * and the Undone words show once per entry. How many lines an entry has is the server's to say, never counted here.
 */
export function firstLines(items: StockMovement[]): Set<string> {
  const seen = new Set<string>();
  const first = new Set<string>();
  for (const m of items) {
    const entry = m.source_id ? `${m.source_type ?? ''}|${m.source_id}` : `line|${m.id ?? ''}`;
    if (!seen.has(entry)) {
      seen.add(entry);
      first.add(m.id ?? '');
    }
  }
  return first;
}

export function UsageRow({ m, branch, where, first }: { m: StockMovement; branch?: string; where?: EntryDistance; first: boolean }) {
  const { me } = useStaff();
  const cost = costOf(m);
  return (
    <li className="rt-card" data-testid="usage-row">
      <p>
        <strong><ToStock item={m.product_id} branch={m.branch_id}>{m.description}</ToStock></strong> {m.code && <span className="hint">({m.code})</span>}{' '}
        <span className={m.kind === 'damage' ? 'badge badge-warning' : 'badge badge-info'}>{m.kind === 'damage' ? 'Damaged' : 'Used'}</span>
        {m.undone && <>{' '}<UndoneMark /></>}
      </p>
      <p>
        <span className="num">{takenOut(m)}</span> taken out on {showDate(dayOf(m))}{branch ? ` at ${branch}` : ''}.
        {cost !== null && <> Worth <Money minor={cost} /> at buying price.</>}
      </p>
      {m.note && <p className="hint">Reason: {m.note}</p>}
      {m.undone && first && <p className="hint" data-testid="usage-undone-words">{undoneWords(m)}. The stock went back.</p>}
      {where && <p className="hint" data-testid="usage-where">Where: {whereWords(where)}</p>}
      {/* Issue #819: the entry's receipt photo, once per entry, on its first line. */}
      {first && <ReceiptPhoto kind="usage" recordId={m.source_id} has={m.has_receipt_photo} canAdd={!m.undone && holdsAt(me, USAGE_REPORT, m.branch_id)} />}
      {first && <UndoUsageAction m={m} />}
    </li>
  );
}

type UsageKind = 'usage' | 'damage' | 'missing';

/** The kinds the address may ask for: the server's kind, the word in the address and what the page says while it shows. */
const KINDS: { kind: UsageKind; word: string; shown: string }[] = [
  { kind: 'usage', word: 'used', shown: 'Showing used stock only.' },
  { kind: 'damage', word: 'damaged', shown: 'Showing damaged stock only.' },
  { kind: 'missing', word: 'missing', shown: 'Showing what stock counts found missing only.' },
];

/**
 * Issue #863: a line a stock count found short, the rows behind Stock health's Found missing. The item opens its stock at
 * that branch; the cost is the server's, present only with retail.profit.read.
 */
function MissingRow({ m, branch }: { m: StockMovement; branch?: string }) {
  const cost = costOf(m);
  return (
    <li className="rt-card" data-testid="missing-row">
      <p>
        <strong><ToStock item={m.product_id} branch={m.branch_id}>{m.description}</ToStock></strong> {m.code && <span className="hint">({m.code})</span>}{' '}
        <span className="badge badge-info">Found missing</span>
      </p>
      <p>
        <span className="num">{takenOut(m)}</span> missing at the stock count on {showDate(dayOf(m))}{branch ? ` at ${branch}` : ''}.
        {cost !== null && <> Worth <Money minor={cost} /> at buying price.</>}
      </p>
    </li>
  );
}

// JUSTIFICATION-A3: issue #816 asks for this list grouped with totals, as the old app did (issue #1139: by year, month and day too).
/** "2 used, 1 damaged", leaving out a kind with none. */
export function kindsWord(g: UsageSummaryGroup): string {
  const parts = [(g.used_count ?? 0) > 0 ? `${g.used_count} used` : '', (g.damaged_count ?? 0) > 0 ? `${g.damaged_count} damaged` : ''].filter(Boolean);
  return parts.join(', ');
}

const usageKind = (filter: {
  productId: string;
  /** Issue #1861: the rows are a name and an amount, so All has one too. */
  plain: boolean;
  /** The person may see what the stock cost somewhere: only then do the rows carry an amount at buying price (review of #1863). */
  cost: boolean;
}): TreeKind<UsageLevel, UsageSummaryGroup> => ({
  name: 'usage',
  plurals: USAGE_PLURALS,
  fetch: (level, chain, sel, page, signal) =>
    retail.usageSummary({ level, chain, signal, branchId: sel.branchId, from: sel.from, to: page.to ?? sel.to, categoryId: sel.categoryId, itemId: sel.itemId ?? (filter.productId || undefined), offset: page.offset }),
  title: (level, g, sel) => timeTitle(level, g.key ?? '', sel) ?? g.label ?? g.key ?? '',
  // The cost is the server's, present only with retail.profit.read; the count and the quantity are for everyone who reads the list.
  figures: (_level, g) => ({
    amount: g.cost_minor !== undefined ? <Money minor={g.cost_minor} /> : undefined,
    meta: (
      <>
        {g.quantity !== undefined && <><span className="num">{qtyWords(g.quantity, g.unit)}</span> taken out, </>}
        {g.records_count === 1 ? '1 record' : `${g.records_count ?? 0} records`}: {kindsWord(g)}
        {g.cost_minor !== undefined && ', at buying price'}
      </>
    ),
  }),
  nothing: 'Nothing was used or damaged here.',
  ...(filter.cost ? { amountWords: 'at buying price' } : {}),
  allFigures: (items, _sel, hasMore, above, aboveMissing) => {
    if (!filter.plain || aboveMissing || (!above && hasMore)) return null;
    const costs = (above ? [above] : items).map((g) => g.cost_minor);
    return costs.every((c) => c !== undefined) ? { amount: <Money minor={costs.reduce((sum, c) => sum + c, 0)} /> } : null;
  },
});

/**
 * The records of an opened item: the list's own rows, read with what was opened above. The chain is always shop, year, month, day,
 * category and item (no Group by here, as the old app; the year and the day of issue #1139), so rows open only under an item and
 * the item names them; the category is above it.
 */
function UsageRows({ sel, all, nameOf }: { sel: ListSelection; all: boolean; nameOf: (id: string | undefined) => string }) {
  const page = useInfiniteQuery({
    queryKey: ['retail', 'usage-history', 'rows', sel],
    queryFn: ({ pageParam, signal }) => retail.usageHistory({ from: sel.from ?? '', to: sel.to ?? '', ...(sel.branchId ? { branchId: sel.branchId } : {}), ...(sel.itemId ? { productId: sel.itemId } : {}), ...(pageParam ? { cursor: pageParam } : {}), signal }),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
  });
  const items = (page.data?.pages ?? []).flatMap((p) => p.items ?? []);
  const first = firstLines(items);
  return (
    <>
      {page.isPending && <Loading />}
      <Problem error={page.error} />
      <ul style={{ listStyle: 'none', padding: 0 }}>
        {items.map((m) => <UsageRow key={m.id} m={m} branch={all && !sel.branchId ? nameOf(m.branch_id) : undefined} first={first.has(m.id ?? '')} />)}
      </ul>
      {page.hasNextPage && <button type="button" onClick={() => void page.fetchNextPage()} disabled={page.isFetchingNextPage}>{page.isFetchingNextPage ? 'Loading' : 'Show older records'}</button>}
    </>
  );
}

export function UsageHistoryPage() {
  const today = businessToday();
  // Issue #798: a count on Stock health opens this page on its days and its branch (`?from=&to=&branch=`).
  const { search: asked, go } = useAddress();
  const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  // Issue #1873: the page as it always was, until this person taps By shop on this phone; then the steps over every day, until By day. A
  // link that names the days or one kind opens the page as it always was.
  const { me } = useStaff();
  const linked = asked.from !== undefined || asked.to !== undefined || asked.kind !== undefined;
  const opens = useOpensOnSteps('usage') && !linked ? 'levels' : 'days';
  const [by, setBy] = useAddressText<'days' | 'levels'>('by', opens, (raw) => raw === 'days' || raw === 'levels', true, false, opens);
  const steps = by === 'levels';
  const [chosenFrom, setFrom] = useState(day(asked.from) ?? lastDays(30, today).from);
  const [chosenTo, setTo] = useState(day(asked.to) ?? today);
  // Issue #1868: on the steps, days taken on the page are a step of their own in the address, so Back goes back to the days it opened on.
  const [stepped, setStepped] = useAddressValue<{ from: string; to: string } | null>('days', null, (d) => (d ? `${d.from}~${d.to}` : null), (raw) => {
    const [, a = '', b] = /^(\d{4}-\d{2}-\d{2})?~(\d{4}-\d{2}-\d{2})$/.exec(raw) ?? [];
    return b && a <= b ? { from: a, to: b } : undefined;
  });
  const from = steps ? (stepped?.from ?? '') : chosenFrom;
  const to = steps ? (stepped?.to ?? today) : chosenTo;
  const choose = (next: boolean) => {
    setBy(next ? 'levels' : 'days');
    // One step for the tap: each view starts on its own days, order and place.
    writeParams({ days: null, order: null, as: null, [DRILL_PARAM]: null }, false);
    keepSteps(me, 'usage', next);
  };
  const askedBranch = typeof asked.branch === 'string' && asked.branch !== '' ? asked.branch : undefined;
  // `?kind=used|damaged|missing` (a count on Stock health) shows only that kind, in the flat list, until Show used and damaged.
  // Issue #863: missing is the short lines of committed stock counts, the rows behind Found missing.
  const [kind, setKind] = useState<UsageKind | undefined>(KINDS.find((k) => k.word === asked.kind)?.kind);
  const kindWord = KINDS.find((k) => k.kind === kind)?.word;
  const unknownBranch = useBranchFromAddress(askedBranch, go, '/staff/retail/usage-history', { from, to, ...(kindWord ? { kind: kindWord } : {}) });
  const top = useBranchView();
  const nameOf = useBranchName();
  const itemBox = useLiveSearch();
  const itemSearch = itemBox.term;
  const [productId, setProductId] = useState('');
  useEffect(() => setProductId(''), [itemSearch]);
  const products = useQuery({ queryKey: ['retail', 'products', 'all', itemSearch], queryFn: ({ signal }) => retail.listProducts({ query: itemSearch, signal }), enabled: itemSearch !== '', placeholderData: keepPreviousData });
  // Issue #816: Flat list as it always was, or Grouped with the server's totals; issue #1139: shop, year, month, day, then
  // category and item, as All sales opens, the shop left out when one is chosen at the top of the page.
  const view = useListView<UsageLevel>(listUser(me), 'usage', USAGE_ORDER, USAGE_ORDER, undefined, undefined, undefined, steps);
  const firstStep = useFirstStep('retail.stock.read', USAGE_ORDER, USAGE_NAMES);
  const grouped = view.view === 'grouped' && kind === undefined;
  // Issue #1861: on the levels the shops are the first step, whichever is chosen at the top; a link that names a shop keeps to it.
  const shops = useReportShops('retail.stock.read', steps && grouped && askedBranch === undefined);
  const all = top.all || shops.every;
  const branch = all ? undefined : (top.branchId ?? undefined);
  const ready = (all || branch !== undefined) && from <= to;
  const shown = withoutShop([...USAGE_ORDER], branch !== undefined || shops.passed);
  // Only the level on screen: the explanation, the item search and the flat list are behind one small icon.
  const plain = view.plain && grouped;
  const page = useInfiniteQuery({
    queryKey: ['retail', 'usage-history', from, to, branch ?? 'all', productId, kind ?? 'both'],
    queryFn: ({ pageParam, signal }) => retail.usageHistory({ from, to, ...(branch ? { branchId: branch } : {}), ...(productId ? { productId } : {}), ...(kind ? { kind } : {}), ...(pageParam ? { cursor: pageParam } : {}), signal }),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: ready && !grouped,
  });
  const items = (page.data?.pages ?? []).flatMap((p) => p.items ?? []);
  const first = firstLines(items);
  // ADR-122: how far from the shop each entry was made, for the owner only (asked for the entries, not the lines).
  const usage = (m: StockMovement) => (m.source_type === 'retail.usage' ? (m.source_id ?? '') : '');
  const where = useEntryDistances('usage', items.map(usage), holds(me, ENTRY_LOCATION));
  const takeDays = (range: { from: string; to: string }) => {
    if (steps) return setStepped(range.from === '' && range.to === today ? null : { from: range.from, to: range.to });
    setFrom(range.from);
    setTo(range.to);
    // Opened from a link (issue #798): the address follows the days chosen, so a reload keeps them and not the old ones.
    if (linked) go('/staff/retail/usage-history', { from: range.from, to: range.to, ...(kindWord ? { kind: kindWord } : {}) }, true);
  };
  const itemSearchBox = (
    <div data-tour="usage-history-filters">
      <SearchBox id="usage-history-item-search" label="Item (start of a word in its name, or its code)" search={itemBox} fetching={products.isPlaceholderData || products.isFetching} count={itemSearch !== '' && products.data ? products.data.length : undefined} />
      {itemSearch !== '' && (
        <>
          <label htmlFor="usage-history-item">Choose the item</label>
          {/* empty: a filter of what the search found; Any of these is always there. */}
          <select id="usage-history-item" value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">Any of these</option>
            {(products.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.description} ({p.code})</option>)}
          </select>
        </>
      )}
    </div>
  );
  return (
    <Gate screen="stock" title="Past usage and damage">
      {!plain && <Hint>Every item taken out of stock as used in the shop or damaged. Choose the days, the branch at the top, or one item. An entry undone stays here marked Undone and counts in no total.</Hint>}
      <PageDays from={from} to={to} named="Last 30 days" openStart={steps} bare={plain && from === '' && to === today} tour="usage-history-days" onChange={takeDays} />
      {/* Issue #1873: one button with words beside the days, By shop (By year with one shop) on the days and By day on the steps, one tap each
          way. One kind asked by a link is a list of its own, with its own way out. */}
      {kind === undefined && <ReportTool><DaysOrSteps days={!steps} first={firstStep} onChange={choose} /></ReportTool>}
      {/* On the steps the Show icon stays: the item search and the flat list have no other place there. */}
      {plain ? (
        <ListGroupBy<UsageLevel> label="Show" chain={shown} order={USAGE_ORDER} names={USAGE_NAMES} onChange={view.setChain} levels={false} before={<><ViewSwitch view={view.view} onChange={view.setView} />{itemSearchBox}</>} />
      ) : itemSearchBox}
      {plain && productId !== '' && <p className="hint">Only: {(products.data ?? []).find((p) => p.id === productId)?.description ?? itemSearch}</p>}
      {unknownBranch !== null && <p className="hint" data-testid="branch-not-yours">That branch cannot be opened here (it is closed, or not one you work at), so this is the branch you are using.</p>}
      {from > to && <p className="hint" role="status">The first day is after the last day. Choose the days again.</p>}
      {kind !== undefined && (
        <div role="status" className="alert alert-info" data-testid="one-kind">
          <p>{KINDS.find((k) => k.kind === kind)?.shown}</p>
          <button type="button" className="btn-sm" onClick={() => { setKind(undefined); go('/staff/retail/usage-history', { from, to }, true); }}>Show used and damaged</button>
        </div>
      )}
      {kind === undefined && !plain && <ViewSwitch view={view.view} onChange={view.setView} />}
      {/* Issue #1139: grouped is how the page opens (year, month, day, as All sales); the tour's list step points at either view. */}
      {grouped && ready && (
        <div data-tour="usage-history-list">
          <ListChain<UsageLevel, UsageSummaryGroup>
            kind={usageKind({ productId, plain, cost: holds(me, PROFIT) })} filterKey={{ productId }} chain={shown} enabled={ready} view={view} rootLabel="Past usage and damage"
            range={{ from, to, ...(branch ? { branchId: branch } : {}) }}
            renderRows={(sel) => <UsageRows sel={sel} all={all} nameOf={nameOf} />}
          />
        </div>
      )}
      {!grouped && <>
      {ready && page.isPending && <Loading />}
      <Problem error={page.error} />
      {page.data && items.length === 0 && kind === 'missing' && <p className="empty-state">No stock count found anything missing in these dates. Choose other dates, or Show used and damaged.</p>}
      {page.data && items.length === 0 && kind !== 'missing' && (
        <EmptyState
          text="Nothing was used or damaged in these dates."
          action={canUse(me, 'usage') ? { label: 'Record usage or damage', to: '/staff/retail/usage' } : { label: 'Show the last year', onClick: () => takeDays({ from: lastDays(365, today).from, to: today }) }}
        />
      )}
      <ul style={{ listStyle: 'none', padding: 0 }} data-tour="usage-history-list">
        {items.map((m) => (m.source_type === 'retail.stocktake'
          ? <MissingRow key={m.id} m={m} branch={all ? nameOf(m.branch_id) : undefined} />
          : <UsageRow key={m.id} m={m} branch={all ? nameOf(m.branch_id) : undefined} where={where.get(usage(m))} first={first.has(m.id ?? '')} />))}
      </ul>
      {page.hasNextPage && <button type="button" onClick={() => void page.fetchNextPage()} disabled={page.isFetchingNextPage}>{page.isFetchingNextPage ? 'Loading' : 'Show older records'}</button>}
      </>}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/usage-history')({ component: reportPage(UsageHistoryPage) });
