import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useAddressRecord } from '../../../app/back';
import { Card, RowList } from '../../../app/ui/ListRow';
import { retail, type CashStep, type CashStepsQuery } from '../../../api/retail';
import { Loading } from '../../../components/states';
import { ReadWaiting } from '../../../offline/saved-report';
import { useStaff } from '../context';
import { rowsIn, type CashFigures, type CashGroup } from './cash-state';
import { cashFigures, cashTitle, type RecordLike } from './cash-ui';
import { useMissingChoice } from './drill-ui';
import { ListChain, ListGroupBy, useListView, type ListExport, type TreeKind } from './list-chain';
import { ReportTool } from '../../../app/ui/PeriodPicker';
import { DaysOrSteps } from './shop-rail';
import { CASH_NAMES, CASH_PLURALS, isTime, listUser, withoutShop, type CashLevel, type CashList, type ListSelection } from './list-chain-state';
import { periodOf } from './sales-chain-state';
import { Problem, useBranchName } from './ui';

// The cash lists of a business that opens its reports by the levels (issue #1868, the second part of #1861; ADR-259): each step is added
// up on the server, a few rows a screen, as All sales and Past purchases are, and the records are read only at the last step, narrowed by
// everything opened above it. Reading four years of records to add them up on the phone took 15 to 43 seconds on a slow line.

/** The list the server adds up for each cash list: the Expenses report is of the expenses. */
const SERVER_LIST: Record<CashList, CashStepsQuery['list']> = {
  expenses: 'expenses', expensesReport: 'expenses', savings: 'savings', bankings: 'bankings', withdrawals: 'withdrawals', advances: 'advances', repayments: 'repayments',
};

/** A row for the records that name no person, category or item: the server keys them by the nil id. */
const NAMELESS: Partial<Record<CashLevel, string>> = { person: 'Not recorded', category: 'No category', item: 'No item' };

/** A row of a step as the tree draws it; a year, a month or a day always knows its days, so the step under it is narrowed by them. */
export function stepOf(level: CashLevel, s: CashStep): CashGroup {
  const key = s.key ?? '';
  const days = isTime(level) && (!s.from || !s.to) ? periodOf(key) : { from: s.from, to: s.to };
  return {
    key, label: s.label || NAMELESS[level] || '', ...(days.from ? { from: days.from } : {}), ...(days.to ? { to: days.to } : {}),
    count: s.count ?? 0, voided: s.voided_count ?? 0, imported: s.imported_count ?? 0,
    ...(s.total_minor !== undefined ? { totalMinor: s.total_minor } : {}), ...(s.owed_minor !== undefined ? { owedMinor: s.owed_minor } : {}),
  };
}

/** The rows of a step together: a total only where every row that counts a record has one. */
export function together(groups: readonly CashGroup[]): CashGroup {
  const sum = (of: (g: CashGroup) => number) => groups.reduce((n, g) => n + of(g), 0);
  const whole = groups.every((g) => g.count === 0 || g.totalMinor !== undefined);
  const owes = groups.some((g) => g.owedMinor !== undefined);
  return {
    key: '', label: 'All', count: sum((g) => g.count), voided: sum((g) => g.voided), imported: sum((g) => g.imported),
    ...(whole ? { totalMinor: sum((g) => g.totalMinor ?? 0) } : {}), ...(owes ? { owedMinor: sum((g) => g.owedMinor ?? 0) } : {}),
  };
}

/** What the records of the last step are read with: the shops, the days and what was opened above. */
export interface StepRead { branchIds?: string[]; from?: string; to?: string; categoryId?: string; itemId?: string; personId?: string; cashOnly?: boolean }

interface StepsProps<T extends RecordLike> {
  list: CashList;
  /** The shops read where none is opened: every one the person may read on the steps. */
  scope: string[] | undefined;
  /** Only the cash of the drawer, as a line of a Cash book day counts it (issue #1870). */
  cashOnly: boolean;
  /** The records are of one shop, so its step is left out. */
  oneShop: boolean;
  levels: readonly CashLevel[];
  known: readonly CashLevel[];
  what: string;
  totalWord: string;
  empty: string;
  figures: CashFigures<T>;
  /** The days chosen: every day to start with. */
  range: ListSelection;
  exporting?: ListExport<CashLevel>;
  /** The way back to the days, By day (issue #1873); on the Expenses report the first choice of its Group by, as it always was. */
  first: { label: string; on: boolean; onPick: () => void };
  /** The Expenses report: its own levels, with Group by. */
  report?: boolean;
  read: (at: StepRead, signal?: AbortSignal) => Promise<T[]>;
  /** One record as a row that opens it; `several`: the records read are of more than one shop, so the row names its own. */
  row: (row: T, several: boolean) => ReactNode;
  /** One record opened. */
  record: (row: T) => ReactNode;
}

export function CashSteps<T extends RecordLike>({ list, scope, cashOnly, oneShop, levels, known, what, totalWord, empty, figures, range, exporting, first, report = false, read, row, record }: StepsProps<T>) {
  const { me } = useStaff();
  const shopName = useBranchName();
  // The order of the visit, in the address; a phone's kept order and place are neither read nor written (useListView, issue #1861).
  const view = useListView<CashLevel>(listUser(me), list, levels, known, undefined, undefined, undefined, true);
  const kind: TreeKind<CashLevel, CashGroup> = {
    name: `cash-${list}`,
    plurals: CASH_PLURALS,
    fetch: (level, _chain, sel, _page, signal) => retail.cashSteps({
      list: SERVER_LIST[list], level, branchIds: sel.branchId ? [sel.branchId] : scope, from: sel.from, to: sel.to, categoryId: sel.categoryId, itemId: sel.itemId, personId: sel.personId, ...(cashOnly ? { cashOnly } : {}), signal,
    }).then((p) => ({ covers: p.covers, items: (p.items ?? []).map((s) => stepOf(level, s)) })),
    title: (level, g, sel) => (level === 'branch' ? g.label || shopName(g.key) : cashTitle(level, g, sel)),
    figures: (_level, g) => cashFigures(g, what, totalWord),
    // The row tapped above says what All comes to; on the first step, its rows together once they are all in.
    allFigures: (items, _sel, hasMore, above, aboveMissing) => (above ? cashFigures(above, what, totalWord) : aboveMissing || hasMore ? null : cashFigures(together(items), what, totalWord)),
    nothing: empty,
    // A record has one shop, category, item and person, so All under one of them is exactly that share.
    oneEach: true,
  };
  return (
    <>
      {/* Issue #1873: on the steps only the steps, where you are, and By day with words where By shop stood on the days; the icon to
          change the grouping is not here. An order already in the address still opens (useListView). The Expenses report has no days to go
          back to and keeps its own levels, with Group by, as it always did. */}
      {report ? <ListGroupBy chain={view.chain} order={known} usual={levels} names={CASH_NAMES} hidden={oneShop ? ['branch'] : []} first={first} onChange={view.setChain} />
        : <ReportTool><DaysOrSteps days={false} onChange={first.onPick} /></ReportTool>}
      <ListChain<CashLevel, CashGroup>
        exporting={exporting} kind={kind} filterKey={[list, scope ?? null, cashOnly]} chain={withoutShop(view.chain, oneShop)} enabled view={view} rootLabel="All records" range={range}
        renderRows={(sel) => <StepRecords list={list} sel={sel} scope={scope} cashOnly={cashOnly} figures={figures} empty={empty} read={read} row={row} record={record} />}
      />
    </>
  );
}

/** The records of the last step, read then and only then; one named in the address opens in their place. */
function StepRecords<T extends RecordLike>({ list, sel, scope, cashOnly, figures, empty, read, row, record }: Pick<StepsProps<T>, 'list' | 'scope' | 'cashOnly' | 'figures' | 'empty' | 'read' | 'row' | 'record'> & { sel: ListSelection }) {
  const at: StepRead = { branchIds: sel.branchId ? [sel.branchId] : scope, from: sel.from, to: sel.to, categoryId: sel.categoryId, itemId: sel.itemId, personId: sel.personId, ...(cashOnly ? { cashOnly } : {}) };
  const query = useQuery({ queryKey: ['retail', `cash-${list}`, 'records', at], queryFn: ({ signal }) => read(at, signal) });
  const rows = rowsIn(query.data ?? [], sel, figures);
  const [id, , closeRecord] = useAddressRecord('record');
  const opened = id === null ? undefined : rows.find((r) => r.id === id);
  useMissingChoice(id !== null && !opened, { settled: query.data !== undefined && !query.isFetching, fetchNextPage: () => undefined }, closeRecord);
  if (query.data === undefined) return query.error ? <Problem error={query.error} retry={() => void query.refetch()} /> : <ReadWaiting read={query} what="list" />;
  if (id !== null) return opened ? <>{record(opened)}</> : <Loading />;
  if (rows.length === 0) return <p className="empty-state">{empty}</p>;
  // The shop's step taken out of Group by: one day's records may be of several shops.
  const several = new Set(rows.map((r) => r.branch_id)).size > 1;
  return <Card><RowList label="Records">{rows.map((r) => row(r, several))}</RowList></Card>;
}
