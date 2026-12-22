import { useQuery } from '@tanstack/react-query';
import { ExportButton } from '../../../app/ui/ExportButton';
import { useState, type ReactNode } from 'react';
import { retailAnalytics, type ItemByShop, type ItemByShopCell } from '../../../api/retail-analytics';
import { RetailError } from '../../../api/retail';
import { branchLabel } from '../../../auth/branch';
import { SkeletonList } from '../../../components/states';
import { Hint } from '../../../app/ui/Hint';
import { Choice, Empty, ToStock } from './analytics-ui';
import { qtyWords } from './units-state';
import { Problem, money, useIsPhone } from './ui';

// Item by shop (issue #1275, ADR-197): each item a row, each shop its own column and a Total column last, as the old master
// sheet showed them. The layout is the AllBranchesTable of My stock (a `stock-matrix` table on a wide screen, a card per item
// with a Show shops button on a phone). Sales analysis shows it as its Shops as columns view, Business evaluation under its
// figures. Money other than sales, and what was bought in or used or spoilt, come only for retail.profit.read, the stock only
// for retail.stock.read: a figure the server left out is never shown as 0. Profit is ADR-194's: gross, then after damage on
// every cell; bad debts, expenses and the net profit only on a shop's total and the grand total. A total over every item has
// no quantities, since units do not add up.

export type Figure = 'all' | 'sold' | 'sales' | 'purchases' | 'lost' | 'gross' | 'profit' | 'net' | 'stock' | 'atCost' | 'atPrice';

const FIGURES: { value: Figure; label: string; profit?: boolean; stock?: boolean }[] = [
  { value: 'all', label: 'Every figure' },
  { value: 'sold', label: 'Quantity sold' },
  { value: 'sales', label: 'Sales' },
  { value: 'purchases', label: 'Bought in', profit: true },
  { value: 'lost', label: 'Used or spoilt', profit: true },
  { value: 'gross', label: 'Gross profit', profit: true },
  { value: 'profit', label: 'Profit after damage', profit: true },
  { value: 'net', label: 'Net profit (shop totals)', profit: true },
  { value: 'stock', label: 'In stock', stock: true },
  { value: 'atCost', label: 'You paid for the stock', profit: true, stock: true },
  { value: 'atPrice', label: 'You can sell the stock for', profit: true, stock: true },
];

const TOPS = [20, 50, 100, 200, 500].map((n) => ({ value: n, label: `Top ${n} items` }));

/** The lines of one cell, in the order of the figure list; only the figures the server sent. */
export function cellLines(c: ItemByShopCell | undefined, unit: string | undefined, figure: Figure): { key: Figure; label: string; text: string }[] {
  if (!c) return [];
  // A quantity and its money, each only when the server sent it: a total over every item has money and no quantity.
  const withMoney = (qty: string | undefined, minor: number | undefined) => {
    const parts = [qty !== undefined ? qtyWords(qty, unit) : null, minor !== undefined ? money(minor) : null].filter((p) => p !== null);
    return parts.length > 0 ? parts.join(', ') : null;
  };
  const amount = (minor: number | undefined) => (minor !== undefined ? `${money(minor)}${minor < 0 ? ' (loss)' : ''}` : null);
  const all: { key: Figure; label: string; text: string | null }[] = [
    { key: 'sold', label: 'Sold', text: c.qty_sold !== undefined ? qtyWords(c.qty_sold, unit) : null },
    { key: 'sales', label: 'Sales', text: money(c.sales_minor ?? 0) },
    { key: 'purchases', label: 'Bought in', text: withMoney(c.qty_purchased, c.purchases_minor) },
    { key: 'lost', label: 'Used or spoilt', text: withMoney(c.qty_used_or_spoilt, c.used_or_spoilt_cost_minor) },
    { key: 'gross', label: 'Gross profit', text: amount(c.gross_profit_minor) },
    { key: 'profit', label: 'Profit after damage', text: amount(c.profit_after_damage_minor) },
    { key: 'net', label: 'Bad debts', text: c.bad_debts_minor !== undefined ? money(c.bad_debts_minor) : null },
    { key: 'net', label: 'Expenses', text: c.expenses_minor !== undefined ? money(c.expenses_minor) : null },
    { key: 'net', label: 'Net profit', text: amount(c.net_profit_minor) },
    { key: 'stock', label: 'In stock', text: c.qty_in_stock !== undefined ? qtyWords(c.qty_in_stock, unit) : null },
    { key: 'atCost', label: 'You paid for the stock', text: c.stock_at_cost_minor !== undefined ? money(c.stock_at_cost_minor) : null },
    { key: 'atPrice', label: 'You can sell the stock for', text: c.stock_at_price_minor !== undefined ? money(c.stock_at_price_minor) : null },
  ];
  return all.filter((l): l is { key: Figure; label: string; text: string } => l.text !== null && (figure === 'all' || l.key === figure));
}

/** One figure alone in a cell: the net profit's line when the Net profit is chosen, else the figure's only line. */
function single(lines: { label: string; text: string }[], figure: Figure): string {
  if (figure === 'net') return lines.find((l) => l.label === 'Net profit')?.text ?? '';
  return lines[0]?.text ?? '';
}

function Cell({ cell, unit, figure }: { cell: ItemByShopCell | undefined; unit?: string; figure: Figure }) {
  const lines = cellLines(cell, unit, figure);
  if (figure !== 'all') return <>{single(lines, figure)}</>;
  return (
    <ul className="shop-qtys">
      {lines.map((l) => <li key={l.label}>{l.label}: <span className="num">{l.text}</span></li>)}
    </ul>
  );
}

const shopName = (b: { code?: string; name?: string; closed?: boolean }) => `${branchLabel(b)}${b.closed ? ' (closed)' : ''}`;

/** A wide screen: a column per shop and the Total last, the totals of every item on the last row. */
export function ItemByShopTable({ data, figure }: { data: ItemByShop; figure: Figure }) {
  const branches = data.branches ?? [];
  const rows = data.by_product_branch ?? [];
  if (rows.length === 0) return <Empty />;
  return (
    <div className="table-wrap" tabIndex={0}><table className="stock-matrix" data-testid="item-by-shop">
      <thead>
        <tr>
          <th>Item</th>
          {branches.map((b) => <th key={b.id} className="num">{shopName(b)}</th>)}
          <th className="num">Total</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td><ToStock item={r.id}>{r.label}</ToStock>{r.code && <><br /><span className="hint">{r.code}</span></>}</td>
            {(r.shops ?? []).map((c) => <td key={c.branch_id} className="num"><Cell cell={c} unit={r.unit} figure={figure} /></td>)}
            <td className="num"><strong><Cell cell={r.total} unit={r.unit} figure={figure} /></strong></td>
          </tr>
        ))}
        <tr data-testid="item-by-shop-totals">
          <td><strong>Every item</strong></td>
          {(data.shop_totals ?? []).map((c) => <td key={c.branch_id} className="num"><Cell cell={c} figure={figure} /></td>)}
          <td className="num"><strong><Cell cell={data.total} figure={figure} /></strong></td>
        </tr>
      </tbody>
    </table></div>
  );
}

/** A phone: a card per item with its total, and Show shops for the shop by shop figures (as AllBranchesList). */
export function ItemByShopList({ data, figure }: { data: ItemByShop; figure: Figure }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const names = Object.fromEntries((data.branches ?? []).map((b) => [b.id ?? '', shopName(b)]));
  const rows = data.by_product_branch ?? [];
  if (rows.length === 0) return <Empty />;
  const lines = (c: ItemByShopCell | undefined, unit?: string) => cellLines(c, unit, figure).map((l) => (
    <div key={l.label} className="rt-row"><span>{l.label}</span><span className="num">{l.text}</span></div>
  ));
  return (
    <ul className="an-cards" data-testid="item-by-shop">
      {rows.map((r) => {
        const id = r.id ?? '';
        const expanded = open[id] === true;
        return (
          <li key={id} className="rt-card">
            <strong><ToStock item={r.id}>{r.label}</ToStock></strong>
            {r.code && <span className="hint">{r.code}</span>}
            <p className="hint">Total</p>
            {lines(r.total, r.unit)}
            <button type="button" className="btn-sm" aria-expanded={expanded} onClick={() => setOpen({ ...open, [id]: !expanded })}>
              {expanded ? 'Hide shops' : 'Show shops'}
            </button>
            {expanded && (r.shops ?? []).map((c) => (
              <div key={c.branch_id}>
                <p className="hint">{names[c.branch_id ?? '']}</p>
                {lines(c, r.unit)}
              </div>
            ))}
          </li>
        );
      })}
      <li className="rt-card" data-testid="item-by-shop-totals">
        <strong>Every item</strong>
        {lines(data.total)}
      </li>
    </ul>
  );
}

/** The matrix with its own choice of figure and rows, for the period and shop of the report it sits in. */
export function ItemByShopReport({ from, to, branchId, quietOnForbidden = false, heading }: { from: string; to: string; /** One shop; absent for every shop the person may read. */ branchId?: string; /** Draw nothing on a 403, for a section that is extra to its page. */ quietOnForbidden?: boolean; /** The heading of a section on another page: drawn with the report, as that section, so a refusal leaves no empty section. */ heading?: ReactNode }) {
  const phone = useIsPhone();
  const [figure, setFigure] = useState<Figure>(phone ? 'sales' : 'all');
  const [top, setTop] = useState(50);
  const report = useQuery({
    queryKey: ['retail', 'item-by-shop', branchId ?? 'all', from, to, top],
    queryFn: () => retailAnalytics.itemByShop({ branchId, from, to, top }),
  });
  const data = report.data;
  // A figure the person may not see is not offered (ADR-055).
  const figures = FIGURES.filter((f) => (!f.profit || data?.profit_visible === true) && (!f.stock || data?.stock_visible === true));
  const shown = figures.some((f) => f.value === figure) ? figure : 'all';
  if (quietOnForbidden && report.error instanceof RetailError && report.error.status === 403) return null;
  return (
    <div data-testid="item-by-shop-report" className={heading ? 'an-section' : undefined}>
      {heading}
      <div className="rt-row">
        <Choice id="ibs-figure" label="Show" value={shown} options={figures} onChange={setFigure} />
        <Choice id="ibs-top" label="Rows to show" value={top} options={TOPS} onChange={setTop} />
      </div>
      {/* Issue #1243 slice 2 (ADR-196): Export takes the days and shop on screen, one sheet per figure, shops as columns. */}
      <ExportButton exportKey="retail.export.item_by_shop" what="the items by shop on screen" params={{ branch_id: branchId ? [branchId] : undefined, from, to }} />
      {data?.profit_visible === true && <Hint>Gross profit is sales less what the items cost. Profit after damage also takes off the cost of what was used or spoilt. Net profit, on each shop's total, also takes off bad debts and expenses, as on the profit drill. Stock is as of today.</Hint>}
      {report.isPending && <SkeletonList label="Loading items by shop" />}
      <Problem error={report.error} />
      {data && (phone ? <ItemByShopList data={data} figure={shown} /> : <ItemByShopTable data={data} figure={shown} />)}
      {data && (data.items_total ?? 0) > (data.by_product_branch ?? []).length && <p className="hint">Showing {(data.by_product_branch ?? []).length} of {data.items_total} items. Raise the rows to show to see more.</p>}
    </div>
  );
}
