import type { SalesSummaryGroup } from '../../../api/retail';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { useGroupLevel, type GroupedFilter } from './sales-grouped';
import { salesWord } from './sales-grouped-state';
import type { ReportView } from './shop-rail';
import { money } from './ui';

// Retail and wholesale apart on All sales (issue #1817, ADR-255): one row for what was sold at the shop's own price and one for each
// price list used, counted by line on the server (GET /retail/sales/summary, group_by=sold_as), so the rows add up to the big amount.
// It is there only where something in these days was sold at a price list: any other shop sees the page as it always was.

/** The key of what was sold at the shop's own price. */
const RETAIL = 'retail';

/** The groups to show, or none: a price list whose every sale here was deleted is no reason to split the page. */
export const soldAsRows = (groups: SalesSummaryGroup[]): SalesSummaryGroup[] =>
  groups.some((g) => g.key !== RETAIL && (g.sales_count ?? 0) > 0) ? groups.filter((g) => (g.sales_count ?? 0) > 0) : [];

/** A sale with both kinds is in both rows, so the numbers of sales can come to more than the total (issue #1821); the money never does. */
const BOTH_KINDS = 'A sale with both kinds counts in both rows.';

/** Says so under the rows, only where it shows. */
export function BothKinds({ rows, total }: { /** The number of sales of each row. */ rows: (number | undefined)[]; total: number }) {
  return rows.reduce<number>((n, r) => n + (r ?? 0), 0) > total ? <p className="hint">{BOTH_KINDS}</p> : null;
}

/** `offered`: the server says this business has price lists (`available_levels`), so any other is not asked at all. */
export function useSoldAs(filter: GroupedFilter, range: { from?: string; to: string }, offered: boolean): SalesSummaryGroup[] {
  const { query, items } = useGroupLevel('sold_as', { ...filter, soldAs: undefined }, range, offered);
  return query.data && !query.isPlaceholderData ? soldAsRows(items) : [];
}

/** "4 sales, profit UGX 755": the figure the amount on the right is not, as an item's row says it. */
function metaOf(g: SalesSummaryGroup, profit: boolean): string {
  const count = salesWord(g.sales_count ?? 0);
  if (profit) return `${count} for ${money(g.total_minor ?? 0)}`;
  return g.profit_minor === undefined ? count : `${count}, profit ${money(g.profit_minor)}`;
}

export function SoldAsCard({ groups, total, view, onPick }: { groups: SalesSummaryGroup[]; /** The page's own number of sales. */ total: number; view: ReportView; /** Opens the items sold this way. */ onPick: (key: string) => void }) {
  if (groups.length === 0) return null;
  const profit = view === 'profit';
  const shown = (minor: number | undefined) => (minor === undefined ? undefined : money(minor));
  return (
    <Card title="Sold as">
      <RowList label="Sold as">
        {groups.map((g) => <ListRow key={g.key} title={g.label ?? 'Unknown'} meta={metaOf(g, profit)} amount={shown(profit ? g.profit_minor : (g.total_minor ?? 0))} onClick={() => onPick(g.key ?? '')} />)}
      </RowList>
      <BothKinds rows={groups.map((g) => g.sales_count)} total={total} />
    </Card>
  );
}
